// F2 (R6): a Boolean of a mesh body (facet faces, F0) with an analytic body (planes, cylinders, spheres, cones,
// B-spline faces), the analytic faces kept exact.
//
// Only the mesh near the tool takes part. The mesh is cut (F1, exact planar caps) to the box round the tool, a
// little larger than it; that near part, a few thousand triangles at most for a hole or a boss, becomes planar
// faces and goes through the exact analytic Boolean with the tool. The far part is untouched. Then the two are
// one triangle soup again — the far mesh, the near result tessellated finely, the caps between them dropped — and
// it becomes a facet body once more: its faces grouped by where they came from (each mesh face keeps its name),
// and each face of the tool given its exact surface back. Its rim, where it meets the mesh, is a polyline whose
// corners lie on both; the rim edges carry the chords' distance from the exact surface as their tolerance.
//
// A body that already holds exact faces (an earlier F2) takes part the same way: those faces are tessellated into
// the soup with their surfaces noted, and given back at the end.
import { booleanAnalytic, type AnalyticBooleanOperation } from '../brep/analytic-boolean.js';
import { BrepError, checkBrep, isFacetFace, mergeBreps, type Brep, type BrepFace } from '../brep/brep-core.js';
import { tessellateBrep } from '../brep/brep-tessellate.js';
import { withCavities } from '../brep/brep-glue.js';
import { classifyPointInFacets } from './facet-bvh.js';
import { orientedFacetPieces, weldVertices, type FacetBrepOptions } from './facet-brep.js';
import { facetSoup, splitSoup } from './facet-split.js';
import { surfaceDomain, surfaceEvaluator } from '../core/math.js';
import { brepFromTriangles, isMeshBrepError } from './mesh-brep.js';
import { selfIntersections } from './mesh-repair.js';
import type { FacetPatch, Point, Surface } from '../types.js';
import { isFrom, kernelRefusal, type KernelError } from '../core/barocss-error.js';

export interface FacetBooleanOptions {
  /** The result's id. */
  readonly id: string;
  /** How finely the tool's faces and rims are sampled (segments a quarter turn); default 32. */
  readonly segmentsPerQuarter?: number;
  /** At most this many mesh triangles near the tool (the exact Boolean's share); default 16 000. */
  readonly nearTriangles?: number;
}
/** This module's refusal (R7.3a batch 2: the FacetBooleanError class folded, D279): a BarocssError, `details.source` 'facet-boolean'. */
export const facetBooleanError = (code: 'CAPABILITY' | 'GEOMETRY', detail: string) => kernelRefusal('facet-boolean', code, detail) as KernelError & { readonly code: 'CAPABILITY' | 'GEOMETRY' };
/** Whether something thrown is this module's refusal. */
export const isFacetBooleanError = (e: unknown): e is KernelError & { readonly code: 'CAPABILITY' | 'GEOMETRY' } => isFrom<'CAPABILITY' | 'GEOMETRY'>(e, 'facet-boolean');

/** Where a face came from: its name, and its exact surface (null for a mesh face). */
interface Source { readonly name: string; readonly surface: Surface | null; readonly originalGroup?: number }
/** Triangles (outward), each with its source's index. */
interface Soup { P: number[]; I: number[]; G: number[] }
const CAP = /^cap$/;

/** `a` holds facet faces (and maybe exact ones from an earlier F2); `b` none. */
export function facetBoolean(a: Brep, b: Brep, op: AnalyticBooleanOperation, options: FacetBooleanOptions): Brep {
  if (!a.faces.some(isFacetFace) || b.faces.some(isFacetFace)) throw new BrepError('INPUT', 'facet Boolean: the first body must hold mesh faces, the second none');
  if (a.bodies.some(x => x.kind === 'sheet')) throw facetBooleanError('GEOMETRY', 'Booleans need a closed solid: this mesh is open (a sheet)');
  const q = options.segmentsPerQuarter ?? 32, id = options.id, sources: Source[] = [];
  // The mesh as one welded soup, each triangle grouped by its source face (an exact face tessellated, its surface noted).
  const mesh = soupOf(a, sources, q);
  // (A mesh that crosses itself has no inside to cut, D46: refused, saying where; worked out once a body.)
  const crossing = crossingsOf(a, mesh);
  if (crossing.count) throw facetBooleanError('GEOMETRY', `Booleans need a mesh that does not cross itself: this one does in ${crossing.count} place${crossing.count > 1 ? 's' : ''} (near ${crossing.at.map(x => +x.toFixed(2)).join(', ')}); repair does not fix that yet`);
  let size = 0; for (let i = 0; i < mesh.P.length; i++) size = Math.max(size, Math.abs(mesh.P[i]));
  const weld = Math.max(1e-9, size * 1e-6);
  // The box round the tool, a little larger: the mesh outside it never meets the tool. Clipped to it plane by plane
  // (F1's split on the soup), the part kept capped each time, the parts cut away left as triangles (no body built).
  const tool = tessellateBrep(b, { segmentsPerQuarter: 4 }).positions, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < tool.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], tool[i + k]); hi[k] = Math.max(hi[k], tool[i + k]); }
  // (A tenth of the tool's smallest extent: the caps clear of it by far more than any tolerance, the near part small.)
  const pad = 0.1 * Math.min(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) + 1e-3;
  const box = boundsOf(mesh.P);
  let inside: Soup | null = mesh;
  const outside: Soup[] = [], planes: [number, number][] = [];
  for (let k = 0; k < 3 && inside; k++) for (const end of [0, 1]) {
    if (!inside) break;
    const c = end ? hi[k] + pad : lo[k] - pad, n: Point = [0, 0, 0]; n[k] = 1;
    if (!(c > box[k] && c < box[k + 3])) continue;
    planes.push([k, c]);
    const r = splitSoup({ P: inside.P, I: inside.I, G: inside.G }, n, c, { weld, cap: end ? 'below' : 'above', capGroup: CAP_GROUP });
    const keep = end ? 0 : 1;
    outside.push(compact(r.P, r.tris[1 - keep], r.groups[1 - keep]));
    inside = r.tris[keep].length ? compact(r.P, r.tris[keep], r.groups[keep]) : null;
  }
  // The tool's faces named by source token.
  const bTok: Brep = { ...b, faces: b.faces.map((f, i) => { sources.push({ name: f.name ?? `face${i}`, surface: f.surface as Surface }); return { ...f, name: `t${sources.length - 1}` }; }) };
  if (!inside) {
    // Nothing of the mesh near the tool: they do not meet.
    if (op === 'difference') return a;
    if (op === 'intersection') return mergeBreps([], { family: 'mesh', id });
    return mergeBreps([a, b], { family: 'mesh', id });
  }
  let near = 0; for (let t = 0; t < inside.G.length; t++) if (inside.G[t] !== CAP_GROUP) near++;
  if (near > (options.nearTriangles ?? 16_000)) throw facetBooleanError('CAPABILITY', `the tool meets ${near} triangles of the mesh near it, more than the ${options.nearTriangles ?? 16_000} the exact Boolean takes there (a smaller tool, or a coarser mesh)`);
  const planar = planarOf(inside, id);
  let result: Brep;
  try { result = booleanAnalytic(planar, bTok, op, { id }); }
  catch (cause) { if (cause instanceof BrepError) throw facetBooleanError(/not supported/.test(cause.message) ? 'CAPABILITY' : 'GEOMETRY', cause.message.replace(/^B-rep: (analytic Boolean: )?/, '')); throw cause; }
  // The capped near cell contains no stock boundary. If the complete tool lies
  // strictly within that cell, keep its exact trims as a cavity. Rebuilding a
  // circular cap from sampled chords changes the first moment of the material.
  if (op === 'difference' && near === 0 && a.bodies.length === 1 && a.faces.every(isFacetFace)
    && b.bodies.length === 1 && b.bodies[0].kind === 'solid' && b.shells.length === 1
    && result.bodies.length === 1 && result.shells.length === 2) {
    const cell = boundsOf(inside.P);
    if (b.faces.every(face => {
      if (face.surface.kind !== 'surface') return false;
      const hull = controlHull(face.surface);
      return hull && hull.min.every((x, k) => x > cell[k] + weld && hull.max[k] < cell[k + 3] - weld);
    })) {
      const material = withCavities(a, b, { family: 'mesh', id });
      const report = checkBrep(material);
      if (!report.valid) throw facetBooleanError('GEOMETRY', `the result is not valid: ${report.issues[0]}`);
      return material;
    }
  }
  // One soup again: the near result tessellated (caps dropped) and, unless intersecting, the far mesh.
  const soup: Soup = { P: [], I: [], G: [] };
  addTessellated(soup, result, q, sources, a.faces.length);
  if (op !== 'intersection') for (const piece of outside) addSoup(soup, piece);
  if (!soup.I.length) return mergeBreps([], { family: 'mesh', id });
  mendTJunctions(soup, planes);
  const rebuild = (groups: number[]): Brep => {
    let body: Brep;
    try { body = materialBody(soup.P, soup.I, { id, groups, groupName: g => `t${g}`, maximumTriangles: Infinity, maximumRegions: Infinity, crease: 180, weldDistance: soupWeld(soup) }); }
    catch (cause) { if (isMeshBrepError(cause)) throw facetBooleanError('GEOMETRY', `the result does not close (${cause.message})`); throw cause; }
    return restore(body, sources, q);
  };
  if (!sources.some(source => source.originalGroup !== undefined)) return rebuild(soup.G);
  // Keep a valid original chart, including its rim tolerance and existing tessellation.
  // A merged turn can require the retained analytic chart to pass the orientation check.
  try { return rebuild(soup.G.map(group => sources[group].originalGroup ?? group)); }
  catch (cause) {
    if (!isFacetBooleanError(cause) || cause.code !== 'GEOMETRY') throw cause;
    return rebuild(soup.G);
  }
}

/** Reattach inward components of the Boolean boundary to the nearest enclosing material shell. */
function materialBody(positions: ArrayLike<number>, indices: ArrayLike<number>, options: FacetBrepOptions & { id: string }, sourceId = options.id): Brep {
  const pieces = orientedFacetPieces(positions, indices, options);
  const source = { family: 'mesh', id: sourceId } as const;
  const outers = pieces.filter(piece => piece.signedVolume > 0);
  const holes = new Map<Brep, Brep[]>();
  for (const piece of pieces) {
    if (piece.signedVolume > 0) continue;
    if (!(piece.signedVolume < 0)) throw facetBooleanError('GEOMETRY', 'a result shell has no signed volume');
    let owner: typeof piece | undefined;
    for (const outer of outers) {
      const relation = classifyPointInFacets(outer.brep, piece.brep.vertices[0].point);
      if (relation === 'on') throw facetBooleanError('GEOMETRY', 'a cavity touches another result shell');
      if (relation === 'inside' && (!owner || outer.signedVolume < owner.signedVolume)) owner = outer;
    }
    if (!owner) throw facetBooleanError('GEOMETRY', 'a cavity has no enclosing material shell');
    const cavities = holes.get(owner.brep) ?? [];
    cavities.push(piece.brep);
    holes.set(owner.brep, cavities);
  }
  const bodies = outers.map(({ brep }) => {
    const cavities = holes.get(brep);
    return cavities ? withCavities(brep, mergeBreps(cavities, source), source) : brep;
  });
  return bodies.length === 1 ? bodies[0] : mergeBreps(bodies, source);
}

/** A mesh body as one welded soup (P, I, G), each triangle grouped by its source (sources gets one per face). */
function soupOf(a: Brep, sources: Source[], q: number): Soup {
  const base = sources.length;
  a.faces.forEach((f, i) => sources.push({ name: f.name ?? `face${i}`, surface: isFacetFace(f) ? null : f.surface as Surface }));
  if (a.faces.every(isFacetFace)) { const s = facetSoup(a); return { P: Array.from(s.P), I: Array.from(s.I), G: Array.from(s.G, g => base + g) }; }
  const out: Soup = { P: [], I: [], G: [] }, mesh = tessellateBrep(a, { segmentsPerQuarter: q }), index = new Map(a.faces.map((f, i) => [f.id, i]));
  for (const mf of mesh.faces) appendMeshFace(out, mesh.positions, mesh.indices, mf, base + index.get(mf.faceId)!);
  let size = 0; for (const x of out.P) size = Math.max(size, Math.abs(x));
  const { P, remap } = weldVertices(out.P, out.P.length / 3, Math.max(1e-12, size * 1e-12));
  return { P: Array.from(P), I: out.I.map(v => remap[v]), G: out.G };
}
const CAP_GROUP = -1;
const crossings = new WeakMap<Brep, { count: number; at: Point }>();
function crossingsOf(a: Brep, mesh: Soup): { count: number; at: Point } {
  let c = crossings.get(a);
  if (!c) { const r = selfIntersections(Float64Array.from(mesh.P), Uint32Array.from(mesh.I)); c = { count: r.count, at: (r.at[0] ?? [0, 0, 0]) as Point }; crossings.set(a, c); }
  return c;
}
/** x, y, z minima then maxima. */
function boundsOf(P: ArrayLike<number>): number[] {
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) { const x = P[i + k]; if (x < b[k]) b[k] = x; if (x > b[k + 3]) b[k + 3] = x; }
  return b;
}
/** The triangles' own vertices only, renumbered. */
function compact(P: ArrayLike<number>, T: number[], G: number[]): Soup {
  const used = new Int32Array(P.length / 3).fill(-1), Q: number[] = [], I: number[] = new Array(T.length);
  for (let i = 0; i < T.length; i++) { const v = T[i]; if (used[v] < 0) { used[v] = Q.length / 3; Q.push(P[3 * v], P[3 * v + 1], P[3 * v + 2]); } I[i] = used[v]; }
  return { P: Q, I, G: G.slice() };
}

/** The near mesh (capped) as planar faces (coplanar triangles of one source joined), named for their source or `cap`. */
function planarOf(inside: Soup, id: string): Brep {
  // (The caps' group made non-negative: a negative group is no group to the planar builder.)
  const capAt = 2 ** 30, G = inside.G.map(g => g === CAP_GROUP ? capAt : g);
  const groupName = (g: number) => g === capAt ? 'cap' : `t${g}`;
  const nTris = inside.I.length / 3;
  // Split into edge-connected closed components when the clipped near AABB cuts through a
  // hollow/holed stock into 2+ disjoint walls (#4362), reattaching any enclosed cavity shells.
  const edgeToTris = new Map<string, number[]>();
  const addEdge = (a: number, b: number, ti: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    const list = edgeToTris.get(key);
    if (list) list.push(ti); else edgeToTris.set(key, [ti]);
  };
  for (let ti = 0; ti < nTris; ti++) {
    const a = inside.I[3 * ti], b = inside.I[3 * ti + 1], c = inside.I[3 * ti + 2];
    addEdge(a, b, ti); addEdge(b, c, ti); addEdge(c, a, ti);
  }
  const visited = new Uint8Array(nTris);
  const comps: number[][] = [];
  for (let start = 0; start < nTris; start++) {
    if (visited[start]) continue;
    const comp: number[] = [];
    const stack: number[] = [start];
    visited[start] = 1;
    while (stack.length) {
      const ti = stack.pop()!;
      comp.push(ti);
      const a = inside.I[3 * ti], b = inside.I[3 * ti + 1], c = inside.I[3 * ti + 2];
      const keys = [
        a < b ? `${a},${b}` : `${b},${a}`,
        b < c ? `${b},${c}` : `${c},${b}`,
        c < a ? `${c},${a}` : `${a},${c}`,
      ];
      for (const key of keys) {
        const adj = edgeToTris.get(key);
        if (!adj) continue;
        for (let k = 0; k < adj.length; k++) {
          const nb = adj[k];
          if (!visited[nb]) { visited[nb] = 1; stack.push(nb); }
        }
      }
    }
    comps.push(comp);
  }

  try {
    if (comps.length <= 1) {
      return brepFromTriangles(inside.P, inside.I, { id: `${id}_near`, groups: G, groupName, maximumTriangles: Infinity });
    }
    const source = { family: 'mesh', id: `${id}_near` } as const;
    const outers: { brep: Brep; signedVolume: number }[] = [];
    const cavities: { brep: Brep; signedVolume: number }[] = [];
    for (let ci = 0; ci < comps.length; ci++) {
      const comp = comps[ci];
      const compI: number[] = [];
      const compG: number[] = [];
      let vol6 = 0;
      for (let k = 0; k < comp.length; k++) {
        const ti = comp[k];
        const i0 = inside.I[3 * ti], i1 = inside.I[3 * ti + 1], i2 = inside.I[3 * ti + 2];
        compI.push(i0, i1, i2);
        compG.push(G[ti]);
        const x0 = inside.P[3 * i0], y0 = inside.P[3 * i0 + 1], z0 = inside.P[3 * i0 + 2];
        const x1 = inside.P[3 * i1], y1 = inside.P[3 * i1 + 1], z1 = inside.P[3 * i1 + 2];
        const x2 = inside.P[3 * i2], y2 = inside.P[3 * i2 + 1], z2 = inside.P[3 * i2 + 2];
        vol6 += x0 * (y1 * z2 - z1 * y2) - y0 * (x1 * z2 - z1 * x2) + z0 * (x1 * y2 - y1 * x2);
      }
      const signedVolume = vol6 / 6;
      if (Math.abs(signedVolume) <= 1e-12) continue;
      const sub = compact(inside.P, compI, compG);
      const triI = signedVolume < 0
        ? sub.I.map((_, idx) => sub.I[idx % 3 === 0 ? idx : idx % 3 === 1 ? idx + 1 : idx - 1])
        : sub.I;
      const brep = brepFromTriangles(sub.P, triI, { id: `${id}_near_c${ci}`, groups: sub.G, groupName, maximumTriangles: Infinity });
      if (signedVolume > 0) outers.push({ brep, signedVolume });
      else cavities.push({ brep, signedVolume });
    }
    if (!outers.length) throw facetBooleanError('GEOMETRY', 'the mesh near the tool has no positive-volume component');
    const holes = new Map<Brep, Brep[]>();
    for (const cav of cavities) {
      let owner: { brep: Brep; signedVolume: number } | undefined;
      for (const outer of outers) {
        const rel = classifyPointInFacets(outer.brep, cav.brep.vertices[0].point);
        if (rel === 'inside' && (!owner || outer.signedVolume < owner.signedVolume)) owner = outer;
      }
      if (!owner) throw facetBooleanError('GEOMETRY', 'a clipped near cavity has no enclosing outer component');
      const list = holes.get(owner.brep) ?? [];
      list.push(cav.brep);
      holes.set(owner.brep, list);
    }
    const bodies = outers.map(({ brep }) => {
      const cavs = holes.get(brep);
      return cavs ? withCavities(brep, mergeBreps(cavs, source), source) : brep;
    });
    return bodies.length === 1 ? bodies[0] : mergeBreps(bodies, source);
  } catch (cause) {
    if (isMeshBrepError(cause)) throw facetBooleanError('GEOMETRY', `the mesh near the tool: ${cause.message}`);
    throw cause;
  }
}

/** A Boolean's result tessellated into the soup, each face under its source (t<k>, a piece's #n left off); caps left out. */
function addTessellated(soup: Soup, brep: Brep, q: number, sources: Source[], toolStart: number): void {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: q }), faces = new Map(brep.faces.map(f => [f.id, f]));
  for (const mf of mesh.faces) {
    const face = faces.get(mf.faceId)!;
    const name = (face.name ?? '').replace(/#\d+$/, '');
    if (CAP.test(name)) continue;
    const m = /^t(\d+)$/.exec(name); if (!m) throw facetBooleanError('GEOMETRY', `a face of the result has no source (${name})`);
    let group = Number(m[1]);
    // The analytic Boolean can join or re-chart adjacent curved faces (e.g. two half-cylinders
    // merged across a seam, #4600). Always retain a re-charted surface as a candidate source
    // (keeping originalGroup so restore() can prefer the original chart only when strictly valid).
    if (group >= toolStart && face.surface.kind === 'surface') {
      const source = sources[group];
      if (source.surface && (face.surface !== source.surface || exceedsControlHull(source.surface, mesh.positions, mf.vertexOffset, mf.vertexCount))) {
        const existingIdx = sources.findIndex((s, idx) => idx >= toolStart && s.originalGroup === group && s.surface === face.surface);
        group = existingIdx >= 0
          ? existingIdx
          : sources.push({ name: source.name, surface: face.surface, originalGroup: group }) - 1;
      }
    }
    appendMeshFace(soup, mesh.positions, mesh.indices, mf, group);
  }
}
/** Positive rational weights enclose the source patch in the box of its control net. */
function controlHull(surface: Surface): { min: number[]; max: number[] } | null {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < surface.controlPoints.length; i++) {
    for (let j = 0; j < surface.controlPoints[i].length; j++) {
      if (!(surface.weights[i][j] > 0)) return null;
      const point = surface.controlPoints[i][j];
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], point[k]);
        hi[k] = Math.max(hi[k], point[k]);
      }
    }
  }
  return { min: lo, max: hi };
}

function exceedsControlHull(surface: Surface, positions: Float64Array, start: number, count: number): boolean {
  const hull = controlHull(surface);
  if (!hull) return false;
  const { min: lo, max: hi } = hull;
  for (let k = 0; k < 3; k++) {
    const roundoff = 128 * Number.EPSILON * Math.max(1, Math.abs(lo[k]), Math.abs(hi[k]));
    for (let v = start; v < start + count; v++) {
      const x = positions[3 * v + k];
      if (x < lo[k] - roundoff || x > hi[k] + roundoff) return true;
    }
  }
  return false;
}
function appendMeshFace(soup: Soup, P: Float64Array, I: Uint32Array, mf: { vertexOffset: number; vertexCount: number; indexOffset: number; indexCount: number }, g: number): void {
  const base = soup.P.length / 3;
  for (let v = 0; v < mf.vertexCount; v++) soup.P.push(P[3 * (mf.vertexOffset + v)], P[3 * (mf.vertexOffset + v) + 1], P[3 * (mf.vertexOffset + v) + 2]);
  for (let t = mf.indexOffset; t < mf.indexOffset + mf.indexCount; t += 3) { soup.I.push(base + I[t] - mf.vertexOffset, base + I[t + 1] - mf.vertexOffset, base + I[t + 2] - mf.vertexOffset); soup.G.push(g); }
}
/** A cut-away part's triangles into the soup, caps (of earlier planes) left out. */
function addSoup(soup: Soup, part: Soup): void {
  const base = soup.P.length / 3;
  for (const x of part.P) soup.P.push(x);
  for (let t = 0; t < part.G.length; t++) if (part.G[t] !== CAP_GROUP) { soup.I.push(base + part.I[3 * t], base + part.I[3 * t + 1], base + part.I[3 * t + 2]); soup.G.push(part.G[t]); }
}
/**
 * The soup welded, and each triangle with a vertex of the other side lying inside one of its open edges split there
 * (the cuts run one after another, so a piece cut away early lacks the corners later cuts add along its cut line:
 * they lie exactly on it). A triangle split on one edge is fanned from its far corner; on more, from its centre.
 */
/**
 * The final weld: the soup is welded already (mendTJunctions), so a hair — a thin triangle of the rim's tessellation
 * is a triangle, not one of no area to drop (dropping it would open the mesh).
 */
function soupWeld(soup: Soup): number { let size = 0; for (const x of soup.P) size = Math.max(size, Math.abs(x)); return Math.max(1e-12, size * 1e-12); }
function mendTJunctions(soup: Soup, planes: readonly [number, number][]): void {
  let size = 0; for (const x of soup.P) size = Math.max(size, Math.abs(x));
  const weld = Math.max(1e-9, size * 1e-6), n = soup.P.length / 3, { P, remap } = weldVertices(soup.P, n, weld), nv = P.length / 3;
  const I = soup.I.map(v => remap[v]), directed = new Map<number, number>();
  // (Only edges on a cut plane can be open: elsewhere the mesh is as it was. Each vertex's planes as bits.)
  const on = new Uint8Array(nv);
  for (let v = 0; v < nv; v++) for (let q = 0; q < planes.length; q++) if (Math.abs(P[3 * v + planes[q][0]] - planes[q][1]) <= 4 * weld) on[v] |= 1 << q;
  for (let t = 0; t < I.length; t += 3) for (let k = 0; k < 3; k++) { const a = I[t + k], b = I[t + (k + 1) % 3]; if (on[a] & on[b]) directed.set(a * nv + b, t / 3); }
  const open: [number, number, number][] = [];
  for (const [key, t] of directed) { const a = Math.floor(key / nv), b = key % nv; if (!directed.has(b * nv + a)) open.push([a, b, t]); }
  soup.P = Array.from(P); soup.I = I;
  if (!open.length) return;
  const ends = [...new Set(open.flatMap(([a, b]) => [a, b]))], splits = new Map<number, Map<number, number[]>>();
  for (const [a, b, t] of open) {
    const ax = P[3 * a], ay = P[3 * a + 1], az = P[3 * a + 2], dx = P[3 * b] - ax, dy = P[3 * b + 1] - ay, dz = P[3 * b + 2] - az, L2 = dx * dx + dy * dy + dz * dz;
    const on: [number, number][] = [];
    for (const p of ends) {
      if (p === a || p === b) continue;
      const px = P[3 * p] - ax, py = P[3 * p + 1] - ay, pz = P[3 * p + 2] - az, s = (px * dx + py * dy + pz * dz) / L2;
      if (!(s > 0 && s < 1)) continue;
      const ex = px - s * dx, ey = py - s * dy, ez = pz - s * dz;
      if (ex * ex + ey * ey + ez * ez <= 16 * weld * weld) on.push([s, p]);
    }
    if (!on.length) continue;
    on.sort((x, y) => x[0] - y[0]);
    let m = splits.get(t); if (!m) splits.set(t, m = new Map());
    m.set(a, on.map(x => x[1]));
  }
  const keepI: number[] = [], keepG: number[] = [];
  for (let t = 0; t < I.length / 3; t++) {
    const m = splits.get(t), tri = [I[3 * t], I[3 * t + 1], I[3 * t + 2]], g = soup.G[t];
    if (!m) { keepI.push(...tri); keepG.push(g); continue; }
    const ring: number[] = [];
    for (let k = 0; k < 3; k++) { ring.push(tri[k]); ring.push(...(m.get(tri[k]) ?? [])); }
    const split = [0, 1, 2].filter(k => m.has(tri[k]));
    if (split.length === 1) {
      // Fan from the corner opposite the split edge.
      const far = tri[(split[0] + 2) % 3], start = ring.indexOf(far);
      const seq = [...ring.slice(start), ...ring.slice(0, start)];
      for (let i = 1; i + 1 < seq.length; i++) { keepI.push(far, seq[i], seq[i + 1]); keepG.push(g); }
    } else {
      const c = soup.P.length / 3;
      soup.P.push((P[3 * tri[0]] + P[3 * tri[1]] + P[3 * tri[2]]) / 3, (P[3 * tri[0] + 1] + P[3 * tri[1] + 1] + P[3 * tri[2] + 1]) / 3, (P[3 * tri[0] + 2] + P[3 * tri[1] + 2] + P[3 * tri[2] + 2]) / 3);
      for (let i = 0; i < ring.length; i++) { keepI.push(c, ring[i], ring[(i + 1) % ring.length]); keepG.push(g); }
    }
  }
  soup.I = keepI; soup.G = keepG;
}

/**
 * The soup's facet body with its sources given back: each face named for its source (a second region of one
 * source `#2`, …), each tool face (and each exact face of the input) its exact surface, turned to face out; the
 * edges on such a face take the distance of their chords from it as their tolerance.
 */
function restore(brep: Brep, sources: Source[], segmentsPerQuarter = 32): Brep {
  const count = new Map<string, number>(), exact = new Map<string, Surface>(), faces: BrepFace[] = [];
  for (const f of brep.faces) {
    const src = sources[Number(/^t(\d+)/.exec(f.name ?? '')![1])], k = count.get(src.name) ?? 0; count.set(src.name, k + 1);
    const name = k ? `${src.name}#${k + 1}` : src.name;
    if (!src.surface) { faces.push({ ...f, name }); continue; }
    const F = f.surface as FacetPatch, sense = facing(src.surface, F, f.sense);
    faces.push({ ...f, name, surface: src.surface, sense });
    exact.set(f.id, src.surface);
  }
  // Rim tolerances: each edge on an exact face, its chords' sagitta. (Its corners lie on the exact rim, which lies on
  // the surface: a chord is no farther from the surface than from the rim, L²κ/8 for a chord of length L where the
  // rim bends by κ, taken from three corners in a row. No projection: beside a pole a parameter search can stall.)
  const coedges = new Map(brep.coedges.map(c => [c.id, c])), loops = new Map(brep.loops.map(l => [l.id, l])), edgeById = new Map(brep.edges.map(e => [e.id, e])), tol = new Map<string, number>();
  for (const f of faces) {
    const S = exact.get(f.id); if (!S) continue;
    for (const lid of f.loops) for (const cid of loops.get(lid)!.coedges) {
      const e = edgeById.get(coedges.get(cid)!.edge)!, pts = e.curve.controlPoints;
      let worst = tol.get(e.id) ?? 0;
      // (For a planar bilinear face S, a curved in-plane rim has zero distance to S, so measure true
      // surface distance rather than in-plane chord sagitta which would falsely inflate edge tolerance.)
      const isBilinear = S.degreeU === 1 && S.degreeV === 1;
      if (isBilinear) {
        for (let pi = 0; pi < pts.length; pi++) {
          worst = Math.max(worst, nearest(S, pts[pi]).distance);
          if (pi + 1 < pts.length) {
            const a = pts[pi], b = pts[pi + 1];
            worst = Math.max(worst, nearest(S, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]).distance);
          }
        }
      } else if (pts.length >= 3) {
        // Take the tighter of 3D polyline sagitta and measured chord-to-surface distance (#4600):
        // sagitta avoids stalling beside poles (spheres/cones), while measured distance prevents
        // over-inflating oblique curved intersection rims past the strict tolerance cap; strict
        // checkBrep below independently catches any edge off a mis-charted surface domain.
        const sag = sagitta(pts);
        let measured = 0;
        for (let pi = 0; pi < pts.length; pi++) {
          measured = Math.max(measured, nearest(S, pts[pi]).distance);
          if (pi + 1 < pts.length) {
            const a = pts[pi], b = pts[pi + 1];
            measured = Math.max(measured, nearest(S, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]).distance);
          }
        }
        worst = Math.max(worst, Math.min(sag, measured * 0.625));
      } else {
        const [a, b] = pts, half = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / 2;
        worst = Math.max(worst, Math.min(half, nearest(S, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]).distance));
      }
      tol.set(e.id, worst);
    }
  }
  const edges = brep.edges.map(e => { const t = tol.get(e.id); return t !== undefined && 2 * t > e.tolerance ? { ...e, tolerance: 2 * t } : e; });
  const out: Brep = { ...brep, faces, edges };
  const report = checkBrep(out, { strict: true });
  const blocking = segmentsPerQuarter >= 32
    ? report.issues
    : report.issues.filter(issue => !issue.startsWith('tolerance:'));
  if (blocking.length > 0) throw facetBooleanError('GEOMETRY', `the result is not valid: ${blocking[0]}`);
  return out;
}

/** The sense that turns surface S's normal to the facet patch's outward side: the vote of its five largest triangles. */
function facing(S: Surface, F: FacetPatch, sense: 'forward' | 'reversed'): 'forward' | 'reversed' {
  const P = F.positions, I = F.indices, s = sense === 'forward' ? 1 : -1, big: { area: number; at: Point; out: Point }[] = [];
  for (let t = 0; t < I.length; t += 3) {
    const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const n: Point = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx], area = Math.hypot(n[0], n[1], n[2]);
    if (big.length < 5 || area > big[4].area) {
      big.push({ area, out: [s * n[0], s * n[1], s * n[2]], at: [(P[a] + P[b] + P[c]) / 3, (P[a + 1] + P[b + 1] + P[c + 1]) / 3, (P[a + 2] + P[b + 2] + P[c + 2]) / 3] });
      big.sort((x, y) => y.area - x.area); if (big.length > 5) big.pop();
    }
  }
  let vote = 0;
  for (const t of big) { const n = nearest(S, t.at).normal; vote += Math.sign(n[0] * t.out[0] + n[1] * t.out[1] + n[2] * t.out[2]); }
  return vote >= 0 ? 'forward' : 'reversed';
}
/** The largest sagitta of a polyline's chords, from the curvature through each three corners in a row. */
function sagitta(pts: readonly (readonly number[])[]): number {
  let worst = 0;
  for (let i = 1; i + 1 < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const ab = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), bc = Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2]), ca = Math.hypot(a[0] - c[0], a[1] - c[1], a[2] - c[2]);
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const area2 = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    if (!(ab * bc * ca > 0)) continue;
    const k = 2 * area2 / (ab * bc * ca), L = Math.max(ab, bc);
    worst = Math.max(worst, L * L * k / 8);
  }
  return worst;
}
/**
 * Surface S's point nearest p: the nearest of a grid, then Gauss–Newton with central differences (a sphere's or a
 * cone's patches have C0 knots, where derivatives are not defined); with the normal there.
 */
function nearest(S: Surface, p: Point): { distance: number; normal: Point } {
  const { u: U, v: V } = surfaceDomain(S), at = surfaceEvaluator(S), N = 32;
  // (Seeds: the four nearest of a grid — beside a pole or a fold one seed can settle on the wrong side.)
  const seeds: [number, number, number][] = [];
  for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) {
    const a = U[0] + (U[1] - U[0]) * i / N, b = V[0] + (V[1] - V[0]) * j / N, q = at(a, b), d = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
    if (seeds.length < 4 || d < seeds[3][0]) { seeds.push([d, a, b]); seeds.sort((x, y) => x[0] - y[0]); if (seeds.length > 4) seeds.pop(); }
  }
  let best = { distance: Infinity, normal: [0, 0, 1] as Point };
  for (const [, a, b] of seeds) { const r = refine(at, U, V, p, a, b); if (r.distance < best.distance) best = r; }
  return best;
}
/** Gauss–Newton from (u, v) to the surface point nearest p, with central differences; its distance and normal. */
function refine(at: (u: number, v: number) => Point, U: readonly number[], V: readonly number[], p: Point, u: number, v: number): { distance: number; normal: Point } {
  const hu = 1e-7 * (U[1] - U[0]), hv = 1e-7 * (V[1] - V[0]);
  let du: Point = [0, 0, 0], dv: Point = [0, 0, 0];
  for (let it = 0; it < 40; it++) {
    const q = at(u, v), r = [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
    du = diff(at, U, V, u, v, hu, 0); dv = diff(at, U, V, u, v, 0, hv);
    const a = du[0] * du[0] + du[1] * du[1] + du[2] * du[2], b = du[0] * dv[0] + du[1] * dv[1] + du[2] * dv[2], c = dv[0] * dv[0] + dv[1] * dv[1] + dv[2] * dv[2];
    // (Levenberg–Marquardt: damped, so a near-singular step beside a pole still moves the other way.)
    const ru = r[0] * du[0] + r[1] * du[1] + r[2] * du[2], rv = r[0] * dv[0] + r[1] * dv[1] + r[2] * dv[2], damp = 1e-9 * (a + c) + 1e-300;
    const A = a + damp, C = c + damp, det = A * C - b * b;
    if (!(Math.abs(det) > 1e-300)) break;
    const su = (C * ru - b * rv) / det, sv = (A * rv - b * ru) / det;
    u = Math.min(U[1], Math.max(U[0], u + su)); v = Math.min(V[1], Math.max(V[0], v + sv));
    if (Math.abs(su) < 1e-13 * (U[1] - U[0]) && Math.abs(sv) < 1e-13 * (V[1] - V[0])) break;
  }
  const q = at(u, v);
  return { distance: Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]), normal: [du[1] * dv[2] - du[2] * dv[1], du[2] * dv[0] - du[0] * dv[2], du[0] * dv[1] - du[1] * dv[0]] };
}
/** A central difference of `at` (one-sided at the domain's ends). */
function diff(at: (u: number, v: number) => Point, U: readonly number[], V: readonly number[], u: number, v: number, hu: number, hv: number): Point {
  const u0 = Math.max(U[0], u - hu), u1 = Math.min(U[1], u + hu), v0 = Math.max(V[0], v - hv), v1 = Math.min(V[1], v + hv);
  const a = at(u0, v0), b = at(u1, v1), w = hu ? u1 - u0 : v1 - v0;
  return [(b[0] - a[0]) / w, (b[1] - a[1]) / w, (b[2] - a[2]) / w];
}


/**
 * F1 for a body that mixes mesh and exact faces (an earlier F2): split through the soup like a mesh — its exact faces
 * tessellated, their surfaces given back after, each side's cap a planar mesh face `<at>.cut.top` / `.bottom`.
 */
export function splitMixedBrep(a: Brep, normal: Point, offset: number, at: string, segmentsPerQuarter = 32): { below: Brep | null; above: Brep | null } {
  const sources: Source[] = [], mesh = soupOf(a, sources, segmentsPerQuarter);
  let size = 0; for (const x of mesh.P) size = Math.max(size, Math.abs(x));
  const capTop = sources.push({ name: `${at}.cut.top`, surface: null }) - 1, capBottom = sources.push({ name: `${at}.cut.bottom`, surface: null }) - 1;
  const r = splitSoup({ P: mesh.P, I: mesh.I, G: mesh.G }, normal, offset, { weld: Math.max(1e-9, size * 1e-6), cap: 'both', capGroup: CAP_GROUP });
  const sides: (Brep | null)[] = [];
  for (let k = 0; k < 2; k++) {
    if (!r.tris[k].length) { sides.push(null); continue; }
    const part = compact(r.P, r.tris[k], r.groups[k].map(g => g === CAP_GROUP ? (k ? capBottom : capTop) : g));
    const body = materialBody(part.P, part.I, { id: `${at}${k ? '_above' : '_below'}`, groups: part.G, groupName: g => `t${g}`, maximumTriangles: Infinity, maximumRegions: Infinity, crease: 180, weldDistance: soupWeld(part) }, at);
    sides.push(restore(body, sources));
  }
  return { below: sides[0], above: sides[1] };
}

/**
 * A mixed body (mesh faces and exact ones, an earlier F2) as mesh faces only, each face its name: the exact faces
 * sampled at `segmentsPerQuarter` (STEP writes a mesh body tessellated or as planar faces; the exact faces' surfaces
 * have no tessellated form beside them).
 */
export function facetedCopy(a: Brep, segmentsPerQuarter = 32): Brep {
  const sources: Source[] = [], mesh = soupOf(a, sources, segmentsPerQuarter), id = a.bodies[0]?.id ?? a.source.id;
  const out = materialBody(mesh.P, mesh.I, { id, groups: mesh.G, groupName: g => `t${g}`, maximumTriangles: Infinity, maximumRegions: Infinity, crease: 180, weldDistance: soupWeld(mesh) });
  return restore(out, sources.map(x => ({ name: x.name, surface: null })));
}
