// SD3 (R8.1): a SubD cage's topology and edits, as pure functions — each takes a cage and gives a new one (or
// refuses, SubdError INPUT). Shared by the studio's cage editor, the agent tools and headless use: selection by edge
// loop and ring, a validation for overlays, moving, extruding faces and boundary edges, inserting an edge loop,
// deleting faces, bridging two boundary loops, filling a hole, welding, creases, and one mirror plane.
import { symmetricEigen3 } from '../core/section-properties.js';
import { limitPosition, polyMesh, refine, SubdError } from './subd-sd2.js';
import { clamp, len, dot, lerp, div3 } from '../core/vec3.js';

export interface Cage { readonly positions: readonly number[]; readonly faces: readonly (readonly number[])[]; readonly creases?: readonly (readonly [number, number])[] }
type V3 = [number, number, number];
const ek = (a: number, b: number) => a < b ? `${a}_${b}` : `${b}_${a}`;

/** The cage's half-edges and edges: each directed side of a face, each undirected edge with its faces (in order of the faces). */
export interface CageTopology {
  /** `${a}>${b}` → [face, side]: face's side `side` runs a → b. */
  readonly half: ReadonlyMap<string, readonly [number, number]>;
  /** undirected edge → its vertices and the faces using it. */
  readonly edges: ReadonlyMap<string, { readonly a: number; readonly b: number; readonly faces: readonly number[] }>;
  /** per vertex: its faces, and its edges' other ends. */
  readonly vertexFaces: readonly (readonly number[])[]; readonly neighbours: readonly (readonly number[])[];
}
export function cageTopology(c: Cage): CageTopology {
  const nv = c.positions.length / 3, half = new Map<string, [number, number]>(), edges = new Map<string, { a: number; b: number; faces: number[] }>();
  const vertexFaces: number[][] = Array.from({ length: nv }, () => []), neighbours: Set<number>[] = Array.from({ length: nv }, () => new Set());
  c.faces.forEach((f, k) => f.forEach((a, s) => {
    const b = f[(s + 1) % f.length];
    half.set(`${a}>${b}`, [k, s]); vertexFaces[a]?.push(k);
    const key = ek(a, b), e = edges.get(key) ?? { a: Math.min(a, b), b: Math.max(a, b), faces: [] };
    e.faces.push(k); edges.set(key, e); neighbours[a]?.add(b); neighbours[b]?.add(a);
  }));
  return { half, edges, vertexFaces, neighbours: neighbours.map(s => [...s]) };
}

// ---- Validation (for an overlay) --------------------------------------------------------------------------------------

export interface CageValidation {
  readonly valid: boolean;
  /** Edges with more than two faces, or used twice the same way (faces wound against each other). */
  readonly nonManifoldEdges: readonly [number, number][];
  /** Vertices whose faces are not one fan (a bowtie). */
  readonly nonManifoldVertices: readonly number[];
  /** Inside vertices not of valence 4 (extraordinary: caps there, R7), and boundary ones not of 3 (or 2 at a corner). */
  readonly poles: readonly { readonly vertex: number; readonly valence: number }[];
  /** Faces that are not quads (refined once more, R7). */
  readonly ngons: readonly number[];
  /** Edges with one face. */
  readonly boundaryEdges: readonly [number, number][];
  /** Vertices where a crease ends inside the surface. */
  readonly darts: readonly number[];
  /** Vertices no face uses. */
  readonly unused: readonly number[];
}
export function validateCage(c: Cage): CageValidation {
  const t = cageTopology(c), nv = c.positions.length / 3, creased = new Set((c.creases ?? []).map(([a, b]) => ek(a, b)));
  const nonManifoldEdges: [number, number][] = [], boundaryEdges: [number, number][] = [];
  const seen = new Set<string>();
  c.faces.forEach(f => f.forEach((a, s) => { const key = `${a}>${f[(s + 1) % f.length]}`; if (seen.has(key)) nonManifoldEdges.push([a, f[(s + 1) % f.length]]); seen.add(key); }));
  for (const e of t.edges.values()) { if (e.faces.length > 2) nonManifoldEdges.push([e.a, e.b]); if (e.faces.length === 1) boundaryEdges.push([e.a, e.b]); }
  const nonManifoldVertices: number[] = [], poles: { vertex: number; valence: number }[] = [], darts: number[] = [], unused: number[] = [];
  for (let v = 0; v < nv; v++) {
    const faces = t.vertexFaces[v];
    if (!faces.length) { unused.push(v); continue; }
    if (fanSize(c, t, v) !== faces.length) nonManifoldVertices.push(v);
    const valence = t.neighbours[v].length, open = t.neighbours[v].some(w => t.edges.get(ek(v, w))!.faces.length === 1);
    if (open ? !(valence === 3 || valence === 2) : valence !== 4) poles.push({ vertex: v, valence });
    if (!open && t.neighbours[v].filter(w => creased.has(ek(v, w))).length === 1) darts.push(v);
  }
  const ngons = c.faces.flatMap((f, k) => f.length === 4 ? [] : [k]);
  return { valid: !nonManifoldEdges.length && !nonManifoldVertices.length && !unused.length, nonManifoldEdges, nonManifoldVertices, poles, ngons, boundaryEdges, darts, unused };
}
/** How many faces round v are reached walking face to face across its edges (all of them, for a manifold vertex). */
function fanSize(c: Cage, t: CageTopology, v: number): number {
  const start = t.vertexFaces[v][0], seen = new Set([start]), stack = [start];
  while (stack.length) {
    const f = c.faces[stack.pop()!], s = f.indexOf(v);
    for (const w of [f[(s + 1) % f.length], f[(s + f.length - 1) % f.length]]) for (const g of t.edges.get(ek(v, w))!.faces) if (!seen.has(g)) { seen.add(g); stack.push(g); }
  }
  return seen.size;
}

// ---- Selection: edge loops and rings ---------------------------------------------------------------------------------

/**
 * The edge loop through edge a–b: from each end on through the edge opposite at a valence-4 vertex (all quads round
 * it), stopping at any other vertex, a boundary or the start (closed). Edges as [from, to] in the loop's order.
 */
export function edgeLoop(c: Cage, a: number, b: number): [number, number][] {
  const t = cageTopology(c);
  if (!t.edges.has(ek(a, b))) throw new SubdError('INPUT', `${a}–${b} is not an edge of the cage`);
  const walk = (from: number, to: number): [number, number][] => {
    const out: [number, number][] = [];
    let p = from, q = to;
    for (let guard = 0; guard < t.edges.size; guard++) {
      const next = oppositeAt(c, t, p, q);
      if (next === null) break;
      if (ek(q, next) === ek(a, b)) return [...out, [-1, -1]]; // (closed: back at the start)
      out.push([q, next]); p = q; q = next;
    }
    return out;
  };
  const forward = walk(a, b);
  if (forward.length && forward[forward.length - 1][0] === -1) return [[a, b], ...forward.slice(0, -1)];
  const back = walk(b, a);
  return [...back.reverse().map(([x, y]) => [y, x] as [number, number]), [a, b], ...forward];
}
/** At v (reached along u → v), the edge straight across: valence 4, four quads, no boundary — else null. */
function oppositeAt(c: Cage, t: CageTopology, u: number, v: number): number | null {
  const ns = t.neighbours[v];
  if (ns.length !== 4 || t.vertexFaces[v].length !== 4 || t.vertexFaces[v].some(f => c.faces[f].length !== 4)) return null;
  // The opposite neighbour shares no face with u–v.
  const near = new Set(t.edges.get(ek(u, v))!.faces);
  for (const w of ns) if (w !== u && !t.edges.get(ek(v, w))!.faces.some(f => near.has(f))) return w;
  return null;
}
/** The edge ring through a–b: across each quad to its opposite edge, on into the next face, stopping at a non-quad, a boundary or the start. Edges oriented alike (their first ends on one side). */
export function edgeRing(c: Cage, a: number, b: number): [number, number][] {
  const t = cageTopology(c);
  const e = t.edges.get(ek(a, b));
  if (!e) throw new SubdError('INPUT', `${a}–${b} is not an edge of the cage`);
  const walk = (p: number, q: number, face: number): { edges: [number, number][]; closed: boolean } => {
    const out: [number, number][] = [];
    let x = p, y = q, f = face;
    for (let guard = 0; guard < t.edges.size; guard++) {
      const F = c.faces[f]; if (F.length !== 4) break;
      const i = F.indexOf(x), j = F.indexOf(y);
      // The quad's opposite side, oriented alike: x's opposite corner is across from x along the other diagonal pair.
      const step = (j - i + 4) % 4 === 1 ? 1 : -1, x2 = F[(i - step + 4) % 4], y2 = F[(j + step + 4) % 4];
      if (ek(x2, y2) === ek(a, b)) return { edges: out, closed: true };
      out.push([x2, y2]);
      const next = t.edges.get(ek(x2, y2))!.faces.find(g => g !== f);
      if (next === undefined) break;
      x = x2; y = y2; f = next;
    }
    return { edges: out, closed: false };
  };
  const [f0, f1] = e.faces;
  const one = walk(a, b, f0);
  if (one.closed || f1 === undefined) return [[a, b], ...one.edges];
  const two = walk(a, b, f1);
  return [...two.edges.reverse(), [a, b], ...one.edges];
}

// ---- Edits ------------------------------------------------------------------------------------------------------------

const pt = (c: Cage, v: number): V3 => [c.positions[3 * v], c.positions[3 * v + 1], c.positions[3 * v + 2]];
const withCreases = (c: Cage, faces: number[][], positions: number[], creases: [number, number][]): Cage => creases.length ? { positions, faces, creases } : { positions, faces };

/** The vertices moved by `delta` (a mirror plane's own vertices kept on it: see mirror). */
export function moveVertices(c: Cage, vertices: readonly number[], delta: readonly number[]): Cage {
  const positions = [...c.positions];
  for (const v of new Set(vertices)) for (let a = 0; a < 3; a++) positions[3 * v + a] += delta[a];
  return { ...c, positions };
}
/** The vertices of a selection of vertices, edges ([a, b]) and faces. */
export function selectionVertices(c: Cage, sel: { vertices?: readonly number[]; edges?: readonly (readonly [number, number])[]; faces?: readonly number[] }): number[] {
  return [...new Set([...(sel.vertices ?? []), ...(sel.edges ?? []).flat(), ...(sel.faces ?? []).flatMap(f => c.faces[f])])];
}
/** A face region's outward normal at each of its vertices (the mean of its faces' Newell normals there). */
function regionNormals(c: Cage, faces: readonly number[]): Map<number, V3> {
  const out = new Map<number, V3>();
  for (const k of faces) {
    const f = c.faces[k], n: V3 = [0, 0, 0];
    for (let i = 0; i < f.length; i++) { const p = pt(c, f[i]), q = pt(c, f[(i + 1) % f.length]); n[0] += (p[1] - q[1]) * (p[2] + q[2]); n[1] += (p[2] - q[2]) * (p[0] + q[0]); n[2] += (p[0] - q[0]) * (p[1] + q[1]); }
    const l = len(n) || 1;
    for (const v of f) { const m = out.get(v) ?? [0, 0, 0]; out.set(v, [m[0] + n[0] / l, m[1] + n[1] / l, m[2] + n[2] / l]); }
  }
  for (const [v, m] of out) { const l = len(m) || 1; out.set(v, div3(m, l)); }
  return out;
}
/**
 * Extrude the faces as one region. Keep the original boundary vertices for the side quads and move the cap
 * vertices `distance` along the region's normals. Reuse interior vertices that only belong to selected faces.
 * `noWall` can suppress side quads along open edges. Returns the cage and the cap's face and vertex indices.
 */
export function extrudeFaces(c: Cage, faces: readonly number[], distance = 0, noWall?: (a: number, b: number) => boolean): { cage: Cage; faces: number[]; vertices: number[] } {
  const region = new Set(faces);
  if (!region.size || [...region].some(k => !(k >= 0 && k < c.faces.length))) throw new SubdError('INPUT', 'extrude: name faces of the cage');
  const t = cageTopology(c), normals = regionNormals(c, [...region]), positions = [...c.positions], cap = new Map<number, number>();
  const border: { a: number; b: number; open: boolean }[] = [], borderVertices = new Set<number>();
  for (const k of region) c.faces[k].forEach((a, s, f) => {
    const b = f[(s + 1) % f.length], across = t.edges.get(ek(a, b))!.faces.find(g => g !== k);
    if (across !== undefined && region.has(across)) return;
    border.push({ a, b, open: across === undefined });
    borderVertices.add(a);
    borderVertices.add(b);
  });
  for (const k of region) for (const v of c.faces[k]) if (!cap.has(v)) {
    const n = normals.get(v)!, p = pt(c, v);
    const id = !borderVertices.has(v) && t.vertexFaces[v].every(face => region.has(face)) ? v : positions.length / 3;
    cap.set(v, id);
    for (let axis = 0; axis < 3; axis++) positions[3 * id + axis] = p[axis] + distance * n[axis];
  }
  const out = c.faces.map((f, k) => region.has(k) ? f.map(v => cap.get(v)!) : [...f]);
  for (const { a, b, open } of border) {
    if (open && noWall?.(a, b)) continue;
    out.push([a, b, cap.get(b)!, cap.get(a)!]);
  }
  return { cage: withCreases(c, out, positions, [...(c.creases ?? [])] as [number, number][]), faces: [...region], vertices: [...cap.values()] };
}
/** Boundary edges extruded: each [a, b] (a face's side, no face across) gets a new quad out to a + delta, b + delta (shared along a chain). */
export function extrudeEdges(c: Cage, edges: readonly (readonly [number, number])[], delta: readonly number[]): { cage: Cage; vertices: number[] } {
  const t = cageTopology(c), positions = [...c.positions], copy = new Map<number, number>(), out = c.faces.map(f => [...f]);
  const dup = (v: number) => { let w = copy.get(v); if (w === undefined) { const p = pt(c, v); w = positions.length / 3; positions.push(p[0] + delta[0], p[1] + delta[1], p[2] + delta[2]); copy.set(v, w); } return w; };
  for (const [x, y] of edges) {
    const e = t.edges.get(ek(x, y));
    if (!e || e.faces.length !== 1) throw new SubdError('INPUT', `extrude: ${x}–${y} is not a boundary edge`);
    // (Its face runs a → b; the new quad runs b → a along it, so they meet as twins.)
    const [a, b] = t.half.has(`${x}>${y}`) ? [x, y] : [y, x];
    out.push([b, a, dup(a), dup(b)]);
  }
  return { cage: withCreases(c, out, positions, [...(c.creases ?? [])] as [number, number][]), vertices: [...copy.values()] };
}
/** An edge loop inserted across the ring through a–b, at t along each ring edge (0 at its first end): each quad of the ring split in two; a face at a ring's open end gains the point (it becomes an n-gon). */
export function insertEdgeLoop(c: Cage, a: number, b: number, t = 0.5): { cage: Cage; vertices: number[] } {
  if (!(t > 0 && t < 1)) throw new SubdError('INPUT', 'insert loop: t is between 0 and 1');
  const ring = edgeRing(c, a, b), topo = cageTopology(c), positions = [...c.positions], mid = new Map<string, number>();
  for (const [x, y] of ring) { const p = pt(c, x), q = pt(c, y); mid.set(ek(x, y), positions.length / 3); positions.push(p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1]), p[2] + t * (q[2] - p[2])); }
  const touched = new Set(ring.flatMap(([x, y]) => topo.edges.get(ek(x, y))!.faces));
  const out: number[][] = [];
  c.faces.forEach((f, k) => {
    if (!touched.has(k)) { out.push([...f]); return; }
    // Its cycle with the ring's points inserted; a quad with two of them split along them.
    const cyc: number[] = [], at: number[] = [];
    f.forEach((v, s) => { cyc.push(v); const m = mid.get(ek(v, f[(s + 1) % f.length])); if (m !== undefined) { at.push(cyc.length); cyc.push(m); } });
    if (at.length === 2 && f.length === 4) { const [i, j] = at; out.push(cyc.slice(i, j + 1), [...cyc.slice(j), ...cyc.slice(0, i + 1)]); }
    else out.push(cyc);
  });
  const creases: [number, number][] = [];
  for (const [x, y] of c.creases ?? []) { const m = mid.get(ek(x, y)); if (m === undefined) creases.push([x, y]); else creases.push([x, m], [m, y]); }
  return { cage: withCreases(c, out, positions, creases), vertices: [...mid.values()] };
}
/** The faces removed, and the vertices no face uses any more (renumbered; creases kept where their edges are). */
export function deleteFaces(c: Cage, faces: readonly number[]): Cage {
  const gone = new Set(faces);
  return compact({ ...c, faces: c.faces.filter((_, k) => !gone.has(k)) });
}
/** Vertices no face uses dropped and the rest renumbered; creases on edges no face has any more dropped. */
export function compact(c: Cage): Cage {
  const used = new Map<number, number>(), positions: number[] = [];
  for (const f of c.faces) for (const v of f) if (!used.has(v)) { used.set(v, positions.length / 3); positions.push(...pt(c, v)); }
  const faces = c.faces.map(f => f.map(v => used.get(v)!)), edges = cageTopology({ positions, faces }).edges;
  const creases = (c.creases ?? []).flatMap(([a, b]) => used.has(a) && used.has(b) && edges.has(ek(used.get(a)!, used.get(b)!)) ? [[used.get(a)!, used.get(b)!] as [number, number]] : []);
  return withCreases(c, faces, positions, creases);
}
/** A boundary's edges in order round a hole (or along an open chain), each as its face runs it: [v0, v1, …]. */
export function boundaryLoop(c: Cage, edges: readonly (readonly [number, number])[]): { vertices: number[]; closed: boolean } {
  const t = cageTopology(c), next = new Map<number, number>(), prev = new Map<number, number>();
  for (const [x, y] of edges) {
    const e = t.edges.get(ek(x, y));
    if (!e || e.faces.length !== 1) throw new SubdError('INPUT', `${x}–${y} is not a boundary edge`);
    const [a, b] = t.half.has(`${x}>${y}`) ? [x, y] : [y, x];
    if (next.has(a) || prev.has(b)) throw new SubdError('INPUT', 'the boundary edges branch: give one loop or chain');
    next.set(a, b); prev.set(b, a);
  }
  let start = [...next.keys()].find(v => !prev.has(v)), closed = false;
  if (start === undefined) { start = next.keys().next().value!; closed = true; }
  const vertices = [start];
  for (let v = next.get(start); v !== undefined && v !== start; v = next.get(v)) vertices.push(v);
  if (vertices.length !== (closed ? next.size : next.size + 1)) throw new SubdError('INPUT', 'the boundary edges are not one loop or chain');
  return { vertices, closed };
}
/** A hole filled by one face (an n-gon: R7 refines it), run against its boundary. */
export function fillHole(c: Cage, edges: readonly (readonly [number, number])[]): Cage {
  const { vertices, closed } = boundaryLoop(c, edges);
  if (!closed) throw new SubdError('INPUT', 'fill: the boundary edges do not close round a hole');
  return { ...c, faces: [...c.faces, [...vertices].reverse()] };
}
/**
 * Two boundary loops (or chains) of as many edges bridged by quads. A loop is paired with the other turned the
 * opposite way (each quad meets both as a twin) at the offset that keeps the bridge shortest.
 */
export function bridge(c: Cage, edgesA: readonly (readonly [number, number])[], edgesB: readonly (readonly [number, number])[]): Cage {
  const A = boundaryLoop(c, edgesA), B = boundaryLoop(c, edgesB);
  if (A.closed !== B.closed || A.vertices.length !== B.vertices.length) throw new SubdError('INPUT', `bridge: the two ${A.closed ? 'loops' : 'chains'} differ (${A.vertices.length} and ${B.vertices.length} vertices, ${A.closed ? 'closed' : 'open'} and ${B.closed ? 'closed' : 'open'})`);
  if (A.vertices.some(v => B.vertices.includes(v))) throw new SubdError('INPUT', 'bridge: the two boundaries share a vertex');
  const n = A.vertices.length, a = A.vertices, b = B.vertices;
  // B(i): b run backwards from offset s; the closed case tries every s, the open one pairs the ends.
  let best = 0, bestCost = Infinity;
  for (let s = 0; s < (A.closed ? n : 1); s++) {
    let cost = 0;
    for (let i = 0; i < n; i++) { const p = pt(c, a[i]), q = pt(c, b[A.closed ? (s - i + n) % n : n - 1 - i]); cost += Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); }
    if (cost < bestCost) { bestCost = cost; best = s; }
  }
  const B_ = (i: number) => b[A.closed ? ((best - i) % n + n) % n : n - 1 - i];
  const faces = c.faces.map(f => [...f]);
  for (let i = 0; i < (A.closed ? n : n - 1); i++) faces.push([a[(i + 1) % n], a[i], B_(i), B_(i + 1)]);
  return { ...c, faces };
}
/** The vertices merged into their centroid; faces losing a side keep the rest (one left with fewer than 3 is removed). Refused when the result is not a manifold. */
export function weldVertices(c: Cage, vertices: readonly number[]): Cage {
  if (new Set(vertices).size < 2) throw new SubdError('INPUT', 'weld: give at least two vertices');
  return weldGroups(c, [[...new Set(vertices)]]);
}
/** Vertices within `tolerance` of each other welded, group by group (e.g. two loops brought together). */
export function weldWithin(c: Cage, vertices: readonly number[], tolerance: number): Cage {
  const groups: number[][] = [], taken = new Set<number>();
  for (const v of vertices) {
    if (taken.has(v)) continue;
    const p = pt(c, v), g = vertices.filter(w => !taken.has(w) && Math.hypot(...pt(c, w).map((x, a) => x - p[a])) <= tolerance);
    g.forEach(w => taken.add(w)); if (g.length > 1) groups.push([...new Set(g)]);
  }
  if (!groups.length) throw new SubdError('INPUT', `weld: no two of the vertices are within ${tolerance} mm`);
  return weldGroups(c, groups);
}
/** Each group merged into its first vertex at the group's centroid, all at once. */
function weldGroups(c: Cage, groups: readonly (readonly number[])[]): Cage {
  const to = new Map<number, number>(), positions = [...c.positions];
  for (const g of groups) {
    const m: V3 = [0, 0, 0];
    for (const v of g) { const p = pt(c, v); for (let a = 0; a < 3; a++) m[a] += p[a] / g.length; to.set(v, g[0]); }
    positions.splice(3 * g[0], 3, ...m);
  }
  const map = (v: number) => to.get(v) ?? v;
  const faces = c.faces.map(f => f.map(map).filter((v, i, g) => v !== g[(i + g.length - 1) % g.length])).filter(f => f.length >= 3 && new Set(f).size === f.length);
  const creases = (c.creases ?? []).map(([a, b]) => [map(a), map(b)] as [number, number]).filter(([a, b]) => a !== b);
  const out = compact(withCreases(c, faces, positions, creases)), v = validateCage(out);
  if (!v.valid) throw new SubdError('INPUT', `weld: the cage would not be a manifold (${v.nonManifoldEdges.length} edges, ${v.nonManifoldVertices.length} vertices)`);
  return out;
}
/** Edges made infinitely sharp (on) or smooth again (off). */
export function setCreases(c: Cage, edges: readonly (readonly [number, number])[], on: boolean): Cage {
  const t = cageTopology(c);
  for (const [a, b] of edges) if (!t.edges.has(ek(a, b))) throw new SubdError('INPUT', `crease: ${a}–${b} is not an edge of the cage`);
  const have = new Map((c.creases ?? []).map(([a, b]) => [ek(a, b), [a, b] as [number, number]]));
  for (const [a, b] of edges) { if (on) have.set(ek(a, b), [a, b]); else have.delete(ek(a, b)); }
  return withCreases(c, c.faces.map(f => [...f]), [...c.positions], [...have.values()]);
}

/**
 * Bevel one or more interior manifold cage edges (Rhino 8 Bevel / Blender Ctrl+B):
 * splits each selected edge into a clean quad bevel strip of relative width `ratio` (0 < ratio < 0.5, default 0.25),
 * creates corner cap polygons wherever 3+ beveled edges meet, and keeps the resulting cage 100% manifold.
 * Returns the new cage and the indices of newly created bevel strip faces.
 */
export function bevelEdges(
  c: Cage,
  edges: readonly (readonly [number, number])[],
  ratio = 0.25,
): { cage: Cage; bevelFaces: number[]; cornerFaces: number[] } {
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio >= 0.5) {
    throw new SubdError('INPUT', `bevel: ratio must lie strictly between 0 and 0.5 (got ${ratio})`);
  }
  const t = cageTopology(c);
  const bevelSet = new Set<string>();
  const bevelList: [number, number][] = [];
  for (const [a, b] of edges) {
    const key = ek(a, b);
    const edge = t.edges.get(key);
    if (!edge) throw new SubdError('INPUT', `bevel: ${a}–${b} is not an edge of the cage`);
    if (edge.faces.length !== 2) throw new SubdError('INPUT', `bevel: edge ${a}–${b} must be an interior manifold edge (2 adjacent faces)`);
    if (!bevelSet.has(key)) {
      bevelSet.add(key);
      bevelList.push([edge.a, edge.b]);
    }
  }
  if (!bevelList.length) throw new SubdError('INPUT', 'bevel: pick at least one interior edge');

  const nv = c.positions.length / 3;
  const positions = [...c.positions];
  const pushPt = (p: V3): number => {
    const idx = positions.length / 3;
    positions.push(p[0], p[1], p[2]);
    return idx;
  };
  const lerpPt = (a: number, b: number, s: number): V3 => {
    const pa = pt(c, a), pb = pt(c, b);
    return lerp(pa, pb, s);
  };

  // Collect vertices touched by at least one beveled edge.
  const touched = new Set<number>();
  for (const [a, b] of bevelList) { touched.add(a); touched.add(b); }

  // Per (face, vertex) replacement sequence (usually 1 vertex; 2 vertices at open k=1 bevel ends).
  const faceCornerVerts = new Map<string, number[]>();
  // Corner vertex of face f at original vertex v (the vertex touching the beveled edge on f's side).
  const edgeSideVert = new Map<string, number>(); // key `${f}:${v}` -> vertex index
  // Per-face open-end ear splits for k=1, m>=4 so adjacent quads become quad+tri instead of 5-gons (#5484).
  const faceEarSplits = new Map<number, { q: number; expectedAdj: number; dir: 'after' | 'before' }[]>();
  const addEarSplit = (fi: number, split: { q: number; expectedAdj: number; dir: 'after' | 'before' }) => {
    const list = faceEarSplits.get(fi);
    if (list) list.push(split);
    else faceEarSplits.set(fi, [split]);
  };
  const cornerCaps: number[][] = [];

  for (const v of touched) {
    const vFaces = t.vertexFaces[v];
    if (!vFaces.length) continue;
    // Verify vertex v is interior (closed fan) so cyclic sector partition is well-defined.
    const isBoundary = t.neighbours[v].some(w => (t.edges.get(ek(v, w))?.faces.length ?? 0) < 2);
    if (isBoundary) {
      throw new SubdError('INPUT', `bevel: vertex ${v} lies on an open boundary; close the boundary before beveling`);
    }

    // Build CCW cyclic fan around v: stepping from face f across its incoming edge (prev -> v)
    // enters the face g that contains (v -> prev), which is CCW around the outward normal at v.
    const fan: { face: number; prev: number; next: number }[] = [];
    let curFace = vFaces[0];
    const seenFaces = new Set<number>();
    while (!seenFaces.has(curFace)) {
      seenFaces.add(curFace);
      const fVerts = c.faces[curFace];
      const idx = fVerts.indexOf(v);
      const prev = fVerts[(idx + fVerts.length - 1) % fVerts.length];
      const next = fVerts[(idx + 1) % fVerts.length];
      fan.push({ face: curFace, prev, next });
      const nxt = t.half.get(`${v}>${prev}`);
      if (!nxt) break;
      curFace = nxt[0];
    }
    if (fan.length !== vFaces.length) {
      throw new SubdError('INPUT', `bevel: vertex ${v} is non-manifold`);
    }

    // Rotate fan so fan[0] starts immediately AFTER a beveled edge (i.e. edge (v, fan[0].next) is beveled?
    // Wait: edge between fan[i-1] and fan[i] is (v, fan[i-1].prev) === (v, fan[i].next)!).
    const m = fan.length;
    const isBevelBefore = (i: number) => bevelSet.has(ek(v, fan[i].next));
    const bevelIndices: number[] = [];
    for (let i = 0; i < m; i++) if (isBevelBefore(i)) bevelIndices.push(i);
    const k = bevelIndices.length;
    if (k === 0) continue;

    // Rotate so index 0 has a beveled edge immediately before it (between fan[m-1] and fan[0], i.e. edge v--fan[0].next).
    const rot = bevelIndices[0];
    const rFan = [...fan.slice(rot), ...fan.slice(0, rot)];

    // Note: In rFan[i], incoming edge is prev -> v, outgoing edge is v -> next.
    // The edge between rFan[i-1] and rFan[i] is v -- rFan[i].next (which equals rFan[i-1].prev).
    if (k === 1) {
      // Open end of a bevel chain: only edge e0 = (v, rFan[0].next) === (v, rFan[m-1].prev) is beveled!
      // rFan[0] has v -> w0 (beveled) and w1 -> v (non-beveled, where w1 = rFan[0].prev).
      // rFan[m-1] has w0 -> v (beveled) and v -> w_{m-1} (non-beveled, where w_{m-1} = rFan[m-1].next).
      const wRight = rFan[0].prev;
      const wLeft = rFan[m - 1].next;
      const qRight = pushPt(lerpPt(v, wRight, ratio));
      const qLeft = pushPt(lerpPt(v, wLeft, ratio));
      // rFan[0] replaces v with [qRight]
      faceCornerVerts.set(`${rFan[0].face}:${v}`, [qRight]);
      edgeSideVert.set(`${rFan[0].face}:${v}`, qRight);
      // rFan[m-1] replaces v with [qLeft]
      faceCornerVerts.set(`${rFan[m - 1].face}:${v}`, [qLeft]);
      edgeSideVert.set(`${rFan[m - 1].face}:${v}`, qLeft);
      if (m === 3) {
        // Single spanning face rFan[1]: has wRight (as next) and wLeft (as prev)!
        // In rFan[1], edge order around v is wLeft -> v -> wRight, so replacing v with [qLeft, qRight]
        // creates half-edge qLeft -> qRight, canceling the bevel quad's qRight -> qLeft!
        faceCornerVerts.set(`${rFan[1].face}:${v}`, [qLeft, qRight]);
      } else {
        // m >= 4: close the bevel quad with a clean planar triangle cap [qLeft, qRight, v]
        // and split rFan[1] / rFan[m-2] across qRight / qLeft into quad+tri (zero n-gons, #5484).
        faceCornerVerts.set(`${rFan[1].face}:${v}`, [v, qRight]);
        addEarSplit(rFan[1].face, { q: qRight, expectedAdj: wRight, dir: 'after' });
        faceCornerVerts.set(`${rFan[m - 2].face}:${v}`, [qLeft, v]);
        addEarSplit(rFan[m - 2].face, { q: qLeft, expectedAdj: wLeft, dir: 'before' });
        cornerCaps.push([qLeft, qRight, v]);
      }
      continue;
    }

    // k >= 2: partition rFan into k contiguous sectors separated by beveled edges.
    const sectors: { faces: typeof rFan; vert: number }[] = [];
    let cur: typeof rFan = [rFan[0]];
    for (let i = 1; i < m; i++) {
      if (bevelSet.has(ek(v, rFan[i].next))) {
        sectors.push({ faces: cur, vert: -1 });
        cur = [rFan[i]];
      } else {
        cur.push(rFan[i]);
      }
    }
    sectors.push({ faces: cur, vert: -1 });

    const pv = pt(c, v);
    for (const sec of sectors) {
      let qPos: V3;
      if (sec.faces.length === 1) {
        // Single face bounded by TWO beveled edges (next and prev): offset diagonally into face.
        const f0 = sec.faces[0];
        const p1 = pt(c, f0.next), p2 = pt(c, f0.prev);
        qPos = [
          pv[0] + ratio * (p1[0] - pv[0]) + ratio * (p2[0] - pv[0]),
          pv[1] + ratio * (p1[1] - pv[1]) + ratio * (p2[1] - pv[1]),
          pv[2] + ratio * (p1[2] - pv[2]) + ratio * (p2[2] - pv[2]),
        ];
      } else {
        // Multiple faces sharing internal non-beveled radial edges: average along internal edges.
        let sx = 0, sy = 0, sz = 0;
        const innerCount = sec.faces.length - 1;
        for (let j = 0; j < innerCount; j++) {
          const wInner = sec.faces[j].prev;
          const pw = pt(c, wInner);
          sx += pw[0] - pv[0]; sy += pw[1] - pv[1]; sz += pw[2] - pv[2];
        }
        qPos = [
          pv[0] + (ratio / innerCount) * sx,
          pv[1] + (ratio / innerCount) * sy,
          pv[2] + (ratio / innerCount) * sz,
        ];
      }
      const qIdx = pushPt(qPos);
      sec.vert = qIdx;
      for (const fItem of sec.faces) {
        faceCornerVerts.set(`${fItem.face}:${v}`, [qIdx]);
        edgeSideVert.set(`${fItem.face}:${v}`, qIdx);
      }
    }

    if (k >= 3) {
      // Corner cap polygon in CCW order [q_0, q_1, ..., q_{k-1}]:
      // Wait: check half-edge orientation! Between sec[j-1] (last face has prev=w_j) and sec[j] (first face has next=w_j):
      // In sec[j-1], the bevel edge runs w_j -> v (ending at q_{j-1}).
      // In sec[j], the bevel edge runs v -> w_j (starting at q_j).
      // The bevel quad cancels both with q_{j-1} -> ... -> q_j, closing at v with q_j -> q_{j-1}!
      // Therefore the corner cap cancels q_j -> q_{j-1} with q_{j-1} -> q_j, i.e. [q_0, q_1, ..., q_{k-1}]!
      cornerCaps.push(sectors.map(s => s.vert));
    }
  }

  // 1. Rebuild original faces with replaced corners, splitting k=1 m>=4 open-end ears into quad+tri.
  const newFaces: number[][] = [];
  const earTris: number[][] = [];
  const posAt = (idx: number): V3 => [positions[3 * idx], positions[3 * idx + 1], positions[3 * idx + 2]];
  c.faces.forEach((f, fi) => {
    const poly: number[] = [];
    for (const v of f) {
      const rep = faceCornerVerts.get(`${fi}:${v}`);
      if (rep) poly.push(...rep);
      else poly.push(v);
    }
    const splits = faceEarSplits.get(fi);
    if (splits) {
      for (const sp of splits) {
        if (poly.length < 4) break;
        const idx = poly.indexOf(sp.q);
        if (idx < 0) continue;
        const n = poly.length;
        if (sp.dir === 'after') {
          const i1 = (idx + 1) % n;
          const i2 = (idx + 2) % n;
          const n1 = poly[i1], n2 = poly[i2];
          if (n1 === sp.expectedAdj && n2 !== sp.q) {
            const p0 = posAt(sp.q), p1 = posAt(n1), p2 = posAt(n2);
            const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
            const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
            const area2 = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
            if (area2 > 1e-12) {
              earTris.push([sp.q, n1, n2]);
              poly.splice(i1, 1);
            }
          }
        } else {
          const i1 = (idx - 1 + n) % n;
          const i2 = (idx - 2 + n) % n;
          const p1v = poly[i1], p2v = poly[i2];
          if (p1v === sp.expectedAdj && p2v !== sp.q) {
            const p0 = posAt(p2v), p1 = posAt(p1v), p2 = posAt(sp.q);
            const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
            const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
            const area2 = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
            if (area2 > 1e-12) {
              earTris.push([p2v, p1v, sp.q]);
              poly.splice(i1, 1);
            }
          }
        }
      }
    }
    newFaces.push(poly);
  });
  for (const tri of earTris) newFaces.push(tri);

  // 2. Build one quad bevel strip face per beveled edge (a, b).
  const bevelFaces: number[] = [];
  for (const [a, b] of bevelList) {
    const ab = t.half.get(`${a}>${b}`);
    const ba = t.half.get(`${b}>${a}`);
    if (!ab || !ba) throw new SubdError('INPUT', `bevel: edge ${a}–${b} is missing opposing half-edges`);
    const fAB = ab[0]; // contains a -> b
    const fBA = ba[0]; // contains b -> a
    const qAB_a = edgeSideVert.get(`${fAB}:${a}`);
    const qAB_b = edgeSideVert.get(`${fAB}:${b}`);
    const qBA_a = edgeSideVert.get(`${fBA}:${a}`);
    const qBA_b = edgeSideVert.get(`${fBA}:${b}`);
    if (qAB_a === undefined || qAB_b === undefined || qBA_a === undefined || qBA_b === undefined) {
      throw new SubdError('INPUT', `bevel: failed to resolve bevel corners for edge ${a}–${b}`);
    }
    // Cancel fAB's (qAB_a -> qAB_b) with (qAB_b -> qAB_a), and fBA's (qBA_b -> qBA_a) with (qBA_a -> qBA_b).
    bevelFaces.push(newFaces.length);
    newFaces.push([qAB_b, qAB_a, qBA_a, qBA_b]);
  }

  // 3. Append corner cap faces.
  const cornerFaces: number[] = [];
  for (const cap of cornerCaps) {
    cornerFaces.push(newFaces.length);
    newFaces.push(cap);
  }

  // Preserve creases on untouched edges; drop creases on beveled edges (the bevel replaces the sharp edge).
  const keptCreases = (c.creases ?? [])
    .filter(([a, b]) => !bevelSet.has(ek(a, b)) && !touched.has(a) && !touched.has(b))
    .map(([a, b]): [number, number] => [a, b]);
  const raw = withCreases(c, newFaces, positions, keptCreases);
  const out = compact(raw);
  const val = validateCage(out);
  if (!val.valid) {
    throw new SubdError('INPUT', `bevel: resulting cage is non-manifold (${val.nonManifoldEdges.length} edges, ${val.nonManifoldVertices.length} vertices)`);
  }
  void nv;
  return { cage: out, bevelFaces, cornerFaces };
}

// ---- Relax (Taubin volume-preserving fairing) & Planarize (PCA best-fit plane) ------------------------------------

export interface RelaxVerticesOptions {
  /** Smoothing strength in (0, 1] (default 0.65). Taubin uses λ = 0.5*strength, μ = -0.53*strength. */
  readonly strength?: number;
  /** Number of Taubin λ/μ pairs (default 2). */
  readonly iterations?: number;
  /** Keep open boundary vertices pinned so rims do not shrink (default true). */
  readonly pinBoundary?: boolean;
}

/**
 * Volume-preserving Taubin (λ/μ) Laplacian fairing on the selected vertices (or the entire cage when
 * `vertices` is omitted or empty). Preserves topology, creases, and optionally pins open boundary vertices.
 */
export function relaxVertices(
  c: Cage,
  vertices?: readonly number[],
  options: RelaxVerticesOptions = {},
): Cage {
  const nv = c.positions.length / 3;
  if (nv === 0) return c;
  const strength = options.strength ?? 0.65;
  if (!Number.isFinite(strength) || strength <= 0 || strength > 1) {
    throw new SubdError('INPUT', `relax: strength must be in (0, 1] (got ${strength})`);
  }
  const iterations = clamp(Math.round(options.iterations ?? 2), 1, 20);
  const pinBoundary = options.pinBoundary !== false;

  const t = cageTopology(c);
  const neighbors: number[][] = Array.from({ length: nv }, () => []);
  const boundaryVerts = new Set<number>();
  for (const e of t.edges.values()) {
    neighbors[e.a].push(e.b);
    neighbors[e.b].push(e.a);
    if (e.faces.length < 2) {
      boundaryVerts.add(e.a);
      boundaryVerts.add(e.b);
    }
  }

  let targets: number[];
  if (vertices && vertices.length > 0) {
    const uniq = new Set<number>();
    for (const v of vertices) {
      if (!Number.isInteger(v) || v < 0 || v >= nv) {
        throw new SubdError('INPUT', `relax: vertex ${v} is out of range`);
      }
      uniq.add(v);
    }
    targets = [...uniq];
  } else {
    targets = Array.from({ length: nv }, (_, i) => i);
  }
  if (pinBoundary) {
    targets = targets.filter(v => !boundaryVerts.has(v));
  }
  if (!targets.length) return c;

  const pos = [...c.positions];
  const lam = 0.5 * strength;
  const mu = -0.53 * strength;

  const pass = (factor: number) => {
    const next = [...pos];
    for (const v of targets) {
      const nb = neighbors[v];
      if (!nb.length) continue;
      let sx = 0, sy = 0, sz = 0;
      for (const u of nb) {
        sx += pos[3 * u];
        sy += pos[3 * u + 1];
        sz += pos[3 * u + 2];
      }
      const inv = 1 / nb.length;
      const dx = sx * inv - pos[3 * v];
      const dy = sy * inv - pos[3 * v + 1];
      const dz = sz * inv - pos[3 * v + 2];
      next[3 * v] = pos[3 * v] + factor * dx;
      next[3 * v + 1] = pos[3 * v + 1] + factor * dy;
      next[3 * v + 2] = pos[3 * v + 2] + factor * dz;
    }
    for (let i = 0; i < pos.length; i++) pos[i] = next[i];
  };

  const isGlobal = !vertices || vertices.length === 0 || targets.length === nv;
  for (let it = 0; it < iterations; it++) {
    pass(lam);
    if (isGlobal) pass(mu);
  }

  return {
    ...c,
    positions: pos,
  };
}

/** Deterministic 3×3 symmetric Jacobi eigendecomposition returning the unit eigenvector of the smallest eigenvalue. */
function smallestEigenvector3x3(
  a00: number, a01: number, a02: number,
  a11: number, a12: number, a22: number,
): V3 {
  const { vectors } = symmetricEigen3([a00, a01, a02, a01, a11, a12, a02, a12, a22]);
  const nx = vectors[0], ny = vectors[3], nz = vectors[6];
  const l = Math.hypot(nx, ny, nz);
  return l > 1e-12 ? [nx / l, ny / l, nz / l] : [0, 0, 1];
}

export interface PlanarizeVerticesResult {
  readonly cage: Cage;
  readonly planeOrigin: V3;
  readonly planeNormal: V3;
  readonly maxDeviation: number;
}

/**
 * Projects `vertices` (at least 4 distinct vertex indices, e.g. one quad face or a multi-vertex selection)
 * onto their least-squares PCA best-fit plane.
 */
export function planarizeVertices(c: Cage, vertices: readonly number[]): PlanarizeVerticesResult {
  const nv = c.positions.length / 3;
  const uniq = [...new Set(vertices)];
  if (uniq.length < 4) {
    throw new SubdError('INPUT', 'planarize: select at least 4 vertices (or 1 quad face) to flatten to a plane');
  }
  for (const v of uniq) {
    if (!Number.isInteger(v) || v < 0 || v >= nv) {
      throw new SubdError('INPUT', `planarize: vertex ${v} is out of range`);
    }
  }

  let cx = 0, cy = 0, cz = 0;
  for (const v of uniq) {
    cx += c.positions[3 * v];
    cy += c.positions[3 * v + 1];
    cz += c.positions[3 * v + 2];
  }
  const inv = 1 / uniq.length;
  const origin: V3 = [cx * inv, cy * inv, cz * inv];

  let a00 = 0, a01 = 0, a02 = 0, a11 = 0, a12 = 0, a22 = 0;
  for (const v of uniq) {
    const dx = c.positions[3 * v] - origin[0];
    const dy = c.positions[3 * v + 1] - origin[1];
    const dz = c.positions[3 * v + 2] - origin[2];
    a00 += dx * dx; a01 += dx * dy; a02 += dx * dz;
    a11 += dy * dy; a12 += dy * dz; a22 += dz * dz;
  }
  if (a00 + a11 + a22 < 1e-14) {
    throw new SubdError('INPUT', 'planarize: selected vertices are coincident');
  }
  const normal = smallestEigenvector3x3(a00, a01, a02, a11, a12, a22);

  const pos = [...c.positions];
  let maxDeviation = 0;
  for (const v of uniq) {
    const dx = pos[3 * v] - origin[0];
    const dy = pos[3 * v + 1] - origin[1];
    const dz = pos[3 * v + 2] - origin[2];
    const dist = dx * normal[0] + dy * normal[1] + dz * normal[2];
    if (Math.abs(dist) > maxDeviation) maxDeviation = Math.abs(dist);
    pos[3 * v] -= dist * normal[0];
    pos[3 * v + 1] -= dist * normal[1];
    pos[3 * v + 2] -= dist * normal[2];
  }

  return {
    cage: { ...c, positions: pos },
    planeOrigin: origin,
    planeNormal: normal,
    maxDeviation,
  };
}

export type ThickenCageDirection = 'outward' | 'inward' | 'symmetric';

export interface ThickenCageOptions {
  /** Offset direction relative to the open shell's outward normals. Defaults to `'outward'`. */
  readonly direction?: ThickenCageDirection;
  /** When true, marks both outer and inner rim boundary loops as sharp creases. Defaults to `false`. */
  readonly creaseRim?: boolean;
  /** Optional predicate suppressing rim wall quads on specific boundary edges (e.g. mirror seam edges). */
  readonly noWall?: (a: number, b: number) => boolean;
  /** Optional symmetry plane whose vertices keep zero offset along that axis. */
  readonly pinAxis?: { readonly axis: 0 | 1 | 2; readonly tolerance?: number };
}

export interface ThickenCageResult {
  readonly cage: Cage;
  readonly outerFaceCount: number;
  readonly innerFaceCount: number;
  readonly rimFaceCount: number;
}

/**
 * Gives an open manifold SubD shell uniform closed wall thickness (Rhino `OffsetSubD` / Blender `Solidify`).
 * Duplicates vertices along miter-compensated vertex normals into outer and reversed-winding inner shells
 * and bridges every open boundary loop with manifold quad rim walls.
 */
export function thickenCage(
  c: Cage,
  thickness: number,
  options: ThickenCageOptions = {},
): ThickenCageResult {
  if (!Number.isFinite(thickness) || thickness <= 1e-4 || thickness > 5000) {
    throw new SubdError('INPUT', 'thicken: thickness must be a finite number between 0.001 and 5000 mm');
  }
  const direction = options.direction ?? 'outward';
  if (direction !== 'outward' && direction !== 'inward' && direction !== 'symmetric') {
    throw new SubdError('INPUT', 'thicken: direction must be outward, inward, or symmetric');
  }
  const nv = c.positions.length / 3;
  if (!Number.isInteger(nv) || nv < 3 || !c.faces.length) {
    throw new SubdError('INPUT', 'thicken: cage has no faces to thicken');
  }
  const val = validateCage(c);
  if (!val.valid) {
    throw new SubdError('INPUT', 'thicken: cage must be a valid manifold before thickening');
  }

  const topo = cageTopology(c);
  const rimEdges: [number, number][] = [];
  let totalBoundaryEdges = 0;
  for (let fi = 0; fi < c.faces.length; fi++) {
    const f = c.faces[fi];
    for (let si = 0; si < f.length; si++) {
      const a = f[si];
      const b = f[(si + 1) % f.length];
      const e = topo.edges.get(ek(a, b));
      if (e && e.faces.length === 1) {
        totalBoundaryEdges++;
        if (!options.noWall?.(a, b)) {
          rimEdges.push([a, b]);
        }
      }
    }
  }
  if (totalBoundaryEdges === 0 || rimEdges.length === 0) {
    throw new SubdError('INPUT', 'thicken: requires an open SubD shell with boundary edges (delete a face or start with SubD Tube)');
  }

  // Per-face unit Newell normals
  const faceNormals: V3[] = c.faces.map(f => {
    const n: V3 = [0, 0, 0];
    for (let i = 0; i < f.length; i++) {
      const p = pt(c, f[i]);
      const q = pt(c, f[(i + 1) % f.length]);
      n[0] += (p[1] - q[1]) * (p[2] + q[2]);
      n[1] += (p[2] - q[2]) * (p[0] + q[0]);
      n[2] += (p[0] - q[0]) * (p[1] + q[1]);
    }
    const l = len(n);
    return l > 1e-12 ? div3(n, l) : [0, 0, 1];
  });

  const pinAxis = options.pinAxis;
  const pinTol = pinAxis?.tolerance ?? 1e-6;

  // Smooth vertex normals with clamped miter compensation for even wall thickness around corners
  const vertexNormals: V3[] = new Array(nv);
  const miterScale = new Float64Array(nv);
  for (let v = 0; v < nv; v++) {
    const inc = topo.vertexFaces[v];
    let nx = 0, ny = 0, nz = 0;
    for (const fi of inc) {
      nx += faceNormals[fi][0];
      ny += faceNormals[fi][1];
      nz += faceNormals[fi][2];
    }
    if (pinAxis && Math.abs(c.positions[3 * v + pinAxis.axis]) <= pinTol) {
      if (pinAxis.axis === 0) nx = 0;
      else if (pinAxis.axis === 1) ny = 0;
      else nz = 0;
    }
    const l = Math.hypot(nx, ny, nz);
    const n: V3 = l > 1e-12 ? [nx / l, ny / l, nz / l] : [0, 0, 1];
    vertexNormals[v] = n;

    let cosSum = 0;
    for (const fi of inc) {
      const fn = faceNormals[fi];
      cosSum += dot(fn, n);
    }
    const meanCos = inc.length ? cosSum / inc.length : 1;
    miterScale[v] = 1 / clamp(meanCos, 0.45, 1);
  }

  const outerShift = direction === 'outward' ? thickness : direction === 'symmetric' ? thickness * 0.5 : 0;
  const innerShift = direction === 'inward' ? -thickness : direction === 'symmetric' ? -thickness * 0.5 : 0;

  const positions = new Array<number>(nv * 6);
  for (let v = 0; v < nv; v++) {
    const p = pt(c, v);
    const n = vertexNormals[v];
    const m = miterScale[v];
    const outDist = outerShift * m;
    const inDist = innerShift * m;
    positions[3 * v] = p[0] + outDist * n[0];
    positions[3 * v + 1] = p[1] + outDist * n[1];
    positions[3 * v + 2] = p[2] + outDist * n[2];
    const iv = nv + v;
    positions[3 * iv] = p[0] + inDist * n[0];
    positions[3 * iv + 1] = p[1] + inDist * n[1];
    positions[3 * iv + 2] = p[2] + inDist * n[2];
    if (pinAxis && Math.abs(p[pinAxis.axis]) <= pinTol) {
      positions[3 * v + pinAxis.axis] = 0;
      positions[3 * iv + pinAxis.axis] = 0;
    }
  }

  const faces: number[][] = [];
  for (const f of c.faces) faces.push([...f]);
  for (const f of c.faces) faces.push([...f].reverse().map(v => nv + v));
  for (const [a, b] of rimEdges) {
    faces.push([b, a, nv + a, nv + b]);
  }

  const creaseMap = new Map<string, [number, number]>();
  const addCrease = (a: number, b: number) => {
    const key = ek(a, b);
    if (!creaseMap.has(key)) creaseMap.set(key, [Math.min(a, b), Math.max(a, b)]);
  };
  for (const [a, b] of c.creases ?? []) {
    addCrease(a, b);
    addCrease(nv + a, nv + b);
  }
  if (options.creaseRim) {
    for (const [a, b] of rimEdges) {
      addCrease(a, b);
      addCrease(nv + a, nv + b);
    }
  }

  const out = withCreases(c, faces, positions, [...creaseMap.values()]);
  const outVal = validateCage(out);
  if (!outVal.valid) {
    throw new SubdError('INPUT', 'thicken: resulting shell failed manifold validation');
  }
  return {
    cage: out,
    outerFaceCount: c.faces.length,
    innerFaceCount: c.faces.length,
    rimFaceCount: rimEdges.length,
  };
}

export type FlattenAxis = 'x' | 'y' | 'z';

export interface FlattenVerticesResult {
  readonly cage: Cage;
  readonly coordinate: number;
  readonly movedCount: number;
}

/**
 * Flatten (SetPt) selected cage vertices onto an exact world coordinate plane (`axis = target`,
 * defaulting to the arithmetic mean of the selected vertices along `axis`).
 */
export function flattenVertices(
  c: Cage,
  vertices: readonly number[],
  axis: FlattenAxis,
  target?: number,
): FlattenVerticesResult {
  const k = axis === 'x' ? 0 : axis === 'y' ? 1 : axis === 'z' ? 2 : -1;
  if (k < 0) throw new SubdError('INPUT', `flatten: invalid axis "${String(axis)}" (expected x, y, or z)`);
  if (target !== undefined && !Number.isFinite(target)) {
    throw new SubdError('INPUT', 'flatten: target coordinate must be a finite number');
  }
  const nv = Math.floor(c.positions.length / 3);
  const uniq = [...new Set(vertices)];
  if (uniq.length === 0) throw new SubdError('INPUT', 'flatten: pick at least one vertex, edge, or face');
  for (const v of uniq) {
    if (!Number.isInteger(v) || v < 0 || v >= nv) throw new SubdError('INPUT', `flatten: invalid vertex index ${v}`);
  }
  const coordinate = target !== undefined
    ? target
    : uniq.reduce((sum, v) => sum + c.positions[3 * v + k], 0) / uniq.length;
  const positions = [...c.positions];
  let movedCount = 0;
  for (const v of uniq) {
    const prev = positions[3 * v + k];
    if (Math.abs(prev - coordinate) > 1e-9) movedCount++;
    positions[3 * v + k] = coordinate;
  }
  return { cage: { ...c, positions }, coordinate, movedCount };
}

// ---- Mirror ------------------------------------------------------------------------------------------------------------

export type MirrorAxis = 'x' | 'y' | 'z';
/**
 * The full cage from one half and a mirror plane through the origin across `axis`: the half's vertices on the plane
 * (within `tolerance`) shared, the rest copied across, the copied faces wound back; creases copied. A face lying in
 * the plane is refused (it would be doubled).
 */
export function mirrorCage(half: Cage, axis: MirrorAxis, tolerance = 1e-9): Cage {
  const k = axis === 'x' ? 0 : axis === 'y' ? 1 : 2, nv = half.positions.length / 3, positions = [...half.positions], copy = new Int32Array(nv);
  for (let v = 0; v < nv; v++) {
    if (Math.abs(half.positions[3 * v + k]) <= tolerance) { positions[3 * v + k] = 0; copy[v] = v; continue; }
    const p = pt(half, v); p[k] = -p[k]; copy[v] = positions.length / 3; positions.push(...p);
  }
  for (const f of half.faces) if (f.every(v => copy[v] === v)) throw new SubdError('INPUT', 'mirror: a face lies in the mirror plane');
  const faces = [...half.faces.map(f => [...f]), ...half.faces.map(f => [...f].reverse().map(v => copy[v]))];
  const creases = [...(half.creases ?? []).map(([a, b]) => [a, b] as [number, number]), ...(half.creases ?? []).filter(([a, b]) => copy[a] !== a || copy[b] !== b).map(([a, b]) => [copy[a], copy[b]] as [number, number])];
  return withCreases(half, faces, positions, creases);
}
/**
 * One side of a cage (`side` 1: the positive, −1: the negative) for mirroring across `axis`: the faces with every
 * vertex on that side or on the plane, the plane's vertices snapped onto it. Refused when a face crosses the plane (an
 * edge loop on it first), or when nothing is on that side.
 */
export function halfCage(c: Cage, axis: MirrorAxis, side: 1 | -1 = 1, tolerance = 1e-6): Cage {
  const k = axis === 'x' ? 0 : axis === 'y' ? 1 : 2, x = (v: number) => side * c.positions[3 * v + k];
  for (const f of c.faces) if (f.some(v => x(v) > tolerance) && f.some(v => x(v) < -tolerance)) throw new SubdError('INPUT', `mirror: a face crosses the ${axis.toUpperCase()} plane (insert an edge loop on it first)`);
  const faces = c.faces.filter(f => f.every(v => x(v) >= -tolerance) && f.some(v => x(v) > tolerance));
  if (!faces.length) throw new SubdError('INPUT', `mirror: nothing on that side of the ${axis.toUpperCase()} plane`);
  const positions = [...c.positions];
  for (let v = 0; v < positions.length / 3; v++) if (Math.abs(positions[3 * v + k]) <= tolerance) positions[3 * v + k] = 0;
  return compact({ ...c, positions, faces });
}
/** The half's vertices on the mirror plane put back on it exactly (after a move): they must stay there for the halves to meet. */
export function keepOnPlane(c: Cage, axis: MirrorAxis, onPlane: readonly number[]): Cage {
  const k = axis === 'x' ? 0 : axis === 'y' ? 1 : 2, positions = [...c.positions];
  for (const v of onPlane) positions[3 * v + k] = 0;
  return { ...c, positions };
}

// ---- A fast preview of the limit surface (while a cage is dragged) -------------------------------------------------

/**
 * The cage refined `levels` times by Catmull–Clark (any polygons, sharp rules) and each vertex taken to its limit
 * position: a triangle mesh near the limit surface, cheap enough to redraw while a cage is dragged. The exact B-rep
 * (subdBrep) is built when the drag ends.
 */
const MAX_SUBD_PREVIEW_LEVELS = 4;

export function subdPreviewMesh(c: Cage, levels = 2): { positions: Float64Array; indices: Uint32Array; normals: Float64Array } {
  if (!Number.isInteger(levels) || levels < 0 || levels > MAX_SUBD_PREVIEW_LEVELS) {
    throw new SubdError('INPUT', `subdPreviewMesh: [INVALID_INPUT] levels must be an integer between 0 and ${MAX_SUBD_PREVIEW_LEVELS} (got ${levels})`);
  }
  let mesh = polyMesh(c, true, true);
  for (let l = 0; l < levels; l++) mesh = polyMesh(refine(mesh).cage, true, true);
  const nv = mesh.nv, positions = new Float64Array(3 * nv), normals = new Float64Array(3 * nv), tris: number[] = [];
  for (let v = 0; v < nv; v++) { if (!mesh.fans[v]) continue; const p = limitPosition(mesh, v); positions[3 * v] = p[0]; positions[3 * v + 1] = p[1]; positions[3 * v + 2] = p[2]; }
  for (const f of mesh.F) for (let i = 1; i + 1 < f.length; i++) tris.push(f[0], f[i], f[i + 1]);
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t], b = tris[t + 1], d = tris[t + 2];
    const ux = positions[3 * b] - positions[3 * a], uy = positions[3 * b + 1] - positions[3 * a + 1], uz = positions[3 * b + 2] - positions[3 * a + 2];
    const vx = positions[3 * d] - positions[3 * a], vy = positions[3 * d + 1] - positions[3 * a + 1], vz = positions[3 * d + 2] - positions[3 * a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const v of [a, b, d]) { normals[3 * v] += nx; normals[3 * v + 1] += ny; normals[3 * v + 2] += nz; }
  }
  for (let v = 0; v < nv; v++) { const l = Math.hypot(normals[3 * v], normals[3 * v + 1], normals[3 * v + 2]) || 1; normals[3 * v] /= l; normals[3 * v + 1] /= l; normals[3 * v + 2] /= l; }
  return { positions, indices: Uint32Array.from(tris), normals };
}
