import type { Brep } from './brep-core.js';
import { type CurveRegion2, type CurveSegment2, segAt as segAtAny } from './curved-arrangement.js';
import { dot, scale, sub, dist, dotSub, dist2 } from '../core/vec3.js';
import { type Curve3, type P3, type Surf, nurbsParam, wrap } from './analytic-surface.js';
import { INNER_QUARTERS, curve3, midOf, onCurve, pointOf } from './boolean-geometry.js';
import { SpatialHash3 } from '../core/bvh.js';
import type { Curve } from '../types.js';

import { appendToMapArray } from '../core/kernel-ssot-utils.js';

import { isLineCurve, isForward } from './brep-core.js';
import type { PreindexedBrepTopology } from './brep-types-internal.js';

const _ringLengths = new WeakMap<readonly CurveSegment2[], { len: number; first: CurveSegment2 | undefined; last: CurveSegment2 | undefined; val: number }>();
function ringLength(ring: readonly CurveSegment2[]): number {
  const n = ring.length;
  if (n === 0) return 0;
  const first = ring[0], last = ring[n - 1];
  const hit = _ringLengths.get(ring);
  if (hit && hit.len === n && hit.first === first && hit.last === last) return hit.val;
  let total = 0;
  for (let i = 0; i < n; i++) {
    const g = ring[i];
    if (g.kind === 'line') { total += dist2(g.b, g.a); continue; }
    if (g.kind === 'arc') { total += Math.abs(g.sweep) * g.r; continue; }
    let lastPt = segAtAny(g, 0);
    for (let k = 1; k <= 16; k++) { const q = segAtAny(g, k / 16); total += dist2(q, lastPt); lastPt = q; }
  }
  _ringLengths.set(ring, { len: n, first, last, val: total });
  return total;
}

/** A region's boundary length (exact for lines and arcs; 16 chords for general curves). */
export function regionLength(region: CurveRegion2): number {
  let total = ringLength(region.outer);
  const holes = region.holes;
  for (let i = 0; i < holes.length; i++) total += ringLength(holes[i]);
  return total;
}

/** Conservative O(edges) check directly on input B-rep loops that a frozen face keeps its loops 1:1 without ringsOf(). */
export function frozenFaceKeepsLoops(
  surf: Surf,
  L: readonly (readonly Brep['coedges'][number][])[],
  R: { edges: Map<string, Brep['edges'][number]>; vertices: Map<string, Brep['vertices'][number]> },
  tol: number,
  exactEdges: boolean,
): boolean {
  if (surf.kind === 'cylinder' && surf.mappedChord) return false;
  if (surf.kind === 'nurbs' && (!exactEdges || surf.poles.length > 0)) return false;
  const minChord = 2 * tol;
  for (let i = 0; i < L.length; i++) {
    const loop = L[i];
    for (let j = 0; j < loop.length; j++) {
      const e = R.edges.get(loop[j].edge)!;
      if (e.vertices[0] === e.vertices[1]) return false;
      const p0 = R.vertices.get(e.vertices[0])!.point as P3;
      const p1 = R.vertices.get(e.vertices[1])!.point as P3;
      if (!(dist(p0, p1) > minChord)) return false;
      // On a plane, a degree-2 edge slightly tilted off the plane maps as a fitted curve rather than an exact arc.
      if (surf.kind === 'plane' && e.curve.degree === 2) {
        const cps = e.curve.controlPoints;
        for (let ci = 0; ci < cps.length; ci++) {
          if (Math.abs(dotSub(cps[ci], surf.o, surf.n)) > tol) return false;
        }
      }
      // On a cylinder, only axis-aligned generators (degree 1) and cross-section arcs (degree 2, constant axial height)
      // map to exact 1:1 segments; short chords or tilted curves can split during rebuild.
      if (surf.kind === 'cylinder') {
        if (isLineCurve(e.curve)) {
          const d = sub(p1, p0), axial = dot(d, surf.a);
          if (dist(d, scale(surf.a, axial)) > Math.max(tol, 1e-9 * surf.r)) return false;
        } else if (e.curve.degree === 2) {
          const cps = e.curve.controlPoints, h0 = dot(cps[0], surf.a);
          for (let ci = 1; ci < cps.length; ci++) {
            if (Math.abs(dot(cps[ci], surf.a) - h0) > tol) return false;
          }
        } else {
          return false;
        }
      }
    }
  }
  return true;
}

/** Zero-Map pre-indexed variant of `frozenFaceKeepsLoops` for `buildBrep`-backed operands (#5148). */
export function frozenFaceKeepsLoopsPre(
  surf: Surf,
  brep: Brep,
  pre: PreindexedBrepTopology,
  srcIdx: number,
  tol: number,
  exactEdges: boolean,
): boolean {
  if (surf.kind === 'cylinder' && surf.mappedChord) return false;
  if (surf.kind === 'nurbs' && (!exactEdges || surf.poles.length > 0)) return false;
  const minChord = 2 * tol;
  const ls = pre.fLoopStart[srcIdx], ll = pre.fLoopLen[srcIdx];
  const bEdges = brep.edges, bVerts = brep.vertices;
  for (let k = 0; k < ll; k++) {
    const lIdx = ls + k, cs = pre.lCoedgeStart[lIdx], cl = pre.lCoedgeLen[lIdx];
    for (let ci = 0; ci < cl; ci++) {
      const ei = pre.cEdgeIdx[cs + ci];
      const v0 = pre.eV0Idx[ei], v1 = pre.eV1Idx[ei];
      if (v0 === v1) return false;
      const p0 = bVerts[v0].point as P3, p1 = bVerts[v1].point as P3;
      if (!(dist(p0, p1) > minChord)) return false;
      const e = bEdges[ei];
      if (surf.kind === 'plane' && e.curve.degree === 2) {
        const cps = e.curve.controlPoints;
        for (let pi = 0; pi < cps.length; pi++) {
          if (Math.abs(dotSub(cps[pi], surf.o, surf.n)) > tol) return false;
        }
      }
      if (surf.kind === 'cylinder') {
        if (isLineCurve(e.curve)) {
          const d = sub(p1, p0), axial = dot(d, surf.a);
          if (dist(d, scale(surf.a, axial)) > Math.max(tol, 1e-9 * surf.r)) return false;
        } else if (e.curve.degree === 2) {
          const cps = e.curve.controlPoints, h0 = dot(cps[0], surf.a);
          for (let pi = 1; pi < cps.length; pi++) {
            if (Math.abs(dot(cps[pi], surf.a) - h0) > tol) return false;
          }
        } else {
          return false;
        }
      }
    }
  }
  return true;
}

/** `names`: per piece, its face's name as given (a face split keeps every other face's name exactly, D149). */
/**
 * Each edge whose uses fall in separate lumps (pieces joined through edges used once each way), exactly one forward
 * and one reversed use in each lump: every further lump's uses move to a copy of the edge.
 */
export function splitTouchingEdges(loops: { edge: string; sense: string; index: number }[][][], edges: { id: string }[], id: string, count: number): void {
  const uses = new Map<number, { piece: number; use: { edge: string; sense: string; index: number } }[]>();
  loops.forEach((ls, pi) => { for (const ring of ls) for (const u of ring) { appendToMapArray(uses, u.index, { piece: pi, use: u }); } });
  const root = Array.from({ length: count }, (_, i) => i), find = (x: number): number => { while (root[x] !== x) x = root[x] = root[root[x]]; return x; };
  for (const l of uses.values()) if (l.length === 2 && l[0].use.sense !== l[1].use.sense) root[find(l[0].piece)] = find(l[1].piece);
  for (const [edge, incidences] of uses) {
    if (incidences.length < 4 || incidences.length % 2 !== 0) continue;
    const byComponent = new Map<number, typeof incidences>();
    for (const incidence of incidences) {
      const component = find(incidence.piece), group = byComponent.get(component);
      if (group) group.push(incidence);
      else byComponent.set(component, [incidence]);
    }
    const groups = Array.from(byComponent.values());
    if (groups.length !== incidences.length / 2 ||
      groups.some(group => group.length !== 2 || group[0].use.sense === group[1].use.sense)) continue;
    for (let i = 1; i < groups.length; i++) {
      const index = edges.length, copy = Object.assign({}, edges[edge], { id: `${id}_e${index}` });
      edges.push(copy);
      for (const { use } of groups[i]) {
        use.edge = copy.id;
        use.index = index;
      }
    }
  }
}
/**
 * A loop's uses of one edge out and straight back (consecutive, either sense first, round its end) taken out, again until
 * none (or `keep` uses are left). With a cylinder's face, an edge on its seam stays: the face meets it both ways.
 */
export function unspike(ring: { index: number; sense: string }[], keep: number, seamOf?: { surf: Surf }, edges?: readonly { k?: Curve3; mid?: P3; curve?: Curve }[], seamTol = 0): void {
  for (let again = true; again && ring.length >= Math.max(2, keep);) {
    again = false;
    for (let i = 0; i < ring.length && ring.length >= Math.max(2, keep); i++) {
      const j = (i + 1) % ring.length;
      if (ring[i].index !== ring[j].index || ring[i].sense === ring[j].sense) continue;
      if (seamOf && edges) {
        const rec = edges[ring[i].index];
        const mid = rec.mid ?? (rec.mid = midOf(rec.k ?? (rec.k = curve3(rec.curve!, true))));
        if (onFaceSeam(seamOf, mid, seamTol)) continue;
      }
      if (j > i) ring.splice(i, 2); else { ring.splice(i, 1); ring.splice(0, 1); }
      again = true; break;
    }
  }
}
/** A point a face's loops pass at two distinct vertices (within `tol` of each other), or null. */
export function twicePassed(rings: readonly (readonly { index: number; sense: string }[])[], edgeList: readonly { vertices: readonly [string, string] }[], vertexPoints: ReadonlyMap<string, P3>, tol: number): P3 | null {
  const seen = new Set<string>(), pts: P3[] = [];
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let i = 0; i < ring.length; i++) {
      const u = ring[i], v = edgeList[u.index].vertices, vid = isForward(u) ? v[0] : v[1];
      if (seen.has(vid)) continue;
      seen.add(vid);
      const pt = vertexPoints.get(vid);
      if (pt) pts.push(pt);
    }
  }
  const n = pts.length;
  if (n < 2) return null;
  if (n <= 16) {
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (dist(pts[i], pts[j]) <= tol) return pts[i];
    return null;
  }
  const hash = new SpatialHash3(tol > 0 ? tol * 4 : 1e-6);
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const match = hash.findFirstInRadius(p[0], p[1], p[2], tol, k => dist(pts[k], p) <= tol);
    if (match >= 0) return pts[match];
    hash.insert(p[0], p[1], p[2], i);
  }
  return null;
}
/** Whether x lies on a cylinder face's seam (θ = ref ± π), within seamTol along its wall. */
function onCylinderSeam(f: { surf: Surf }, x: P3, seamTol: number): boolean {
  const s = f.surf; if (s.kind !== 'cylinder') return false;
  const d = sub(x, s.c), th = Math.atan2(dot(d, s.e2), dot(d, s.e1));
  return (Math.PI - Math.abs(wrap(th - s.ref))) * s.r <= seamTol;
}
/** Whether x lies on a face's closed periodic seam where the same face meets both sides of the edge. */
function onFaceSeam(f: { surf: Surf }, x: P3, seamTol: number): boolean {
  if (f.surf.kind === 'cylinder') return onCylinderSeam(f, x, seamTol);
  if (f.surf.kind !== 'nurbs') return false;
  const s = f.surf;
  const closesU = INNER_QUARTERS.every(t => dist(s.ev(s.U[0], s.V[0] + t * (s.V[1] - s.V[0])), s.ev(s.U[1], s.V[0] + t * (s.V[1] - s.V[0]))) <= seamTol);
  const closesV = INNER_QUARTERS.every(t => dist(s.ev(s.U[0] + t * (s.U[1] - s.U[0]), s.V[0]), s.ev(s.U[0] + t * (s.U[1] - s.U[0]), s.V[1])) <= seamTol);
  if (!closesU && !closesV) return false;
  const p = nurbsParam(s, x);
  if (closesU && dist(s.ev(s.U[0], p[1]), x) <= seamTol) return true;
  if (closesV && dist(s.ev(p[0], s.V[0]), x) <= seamTol) return true;
  return false;
}
/**
 * Hierarchically sorts indices by 3D coordinates (x, then y, then z) using transitive gap clustering
 * within `eps` on each axis so tied groups advance strictly to the next axis without comparator non-transitivity.
 */
export function clusterSortAxis(
  indices: readonly number[],
  coordsOf: (i: number) => P3,
  axis: number,
  eps: number,
  fallback?: (group: readonly number[]) => number[],
): number[] {
  if (indices.length <= 1) return [...indices];
  const sorted = [...indices].sort((a, b) => coordsOf(a)[axis] - coordsOf(b)[axis]);
  if (axis >= 2 && !fallback) return sorted;
  const out: number[] = [];
  let start = 0;
  for (let k = 1; k <= sorted.length; k++) {
    if (k < sorted.length && coordsOf(sorted[k])[axis] - coordsOf(sorted[k - 1])[axis] <= eps) continue;
    const group = sorted.slice(start, k);
    if (group.length > 1) {
      const resolved = axis < 2 ? clusterSortAxis(group, coordsOf, axis + 1, eps, fallback) : fallback!(group);
      for (let j = 0; j < resolved.length; j++) out.push(resolved[j]);
    } else out.push(group[0]);
    start = k;
  }
  return out;
}
/** Interior fractions at which the two sides of a lens are checked against each other, both ways (#30866). */
const LENS_SAMPLES: readonly number[] = Object.freeze([0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]);
const LENS_KEY_STRIDE = 67108864;

/**
 * Collapses each thin lens left open by a Boolean (#30866): two edges between the same two vertices, each used once, by
 * two different faces, run opposite ways, and within `lensTol` (tolA + tolB) of each other at every sample both ways,
 * become one edge used once each way. A pair apart by more is left (the rollback guard). Returns how many collapsed.
 */
export function collapseThinLensEdges(
  edges: readonly { readonly id: string; readonly v: readonly [number, number] }[],
  loops: readonly (readonly { edge: string; sense: 'forward' | 'reversed'; index: number }[][])[],
  useCount: Int32Array, usePiece0: Int32Array, usePiece1: Int32Array, useSense0: Int8Array, useSense1: Int8Array,
  fwdCount: Int32Array, revCount: Int32Array,
  curveOf: (e: number) => Curve3, lensTol: number,
): number {
  const once = new Map<number, number[]>();
  for (let e = 0; e < edges.length; e++) {
    if (useCount[e] !== 1) continue;
    const a = edges[e].v[0], b = edges[e].v[1];
    if (a === b) continue;
    const key = (a < b ? a : b) * LENS_KEY_STRIDE + (a < b ? b : a), list = once.get(key);
    if (list) list.push(e); else once.set(key, [e]);
  }
  const from = (e: number) => (useSense0[e] > 0 ? edges[e].v[0] : edges[e].v[1]);
  let n = 0;
  for (const list of once.values()) {
    if (list.length !== 2) continue;
    const keep = list[0], drop = list[1];
    if (usePiece0[keep] === usePiece0[drop] || from(keep) === from(drop)) continue;
    const kk = curveOf(keep), kd = curveOf(drop);
    if (!LENS_SAMPLES.every(u => onCurve(kk, pointOf(kd, u), lensTol) !== null && onCurve(kd, pointOf(kk, u), lensTol) !== null)) continue;
    // drop's one use, from its start to keep's start, onto keep: keep is then run once each way.
    const pi = usePiece0[drop], start = from(drop), sense: 'forward' | 'reversed' = edges[keep].v[0] === start ? 'forward' : 'reversed';
    for (const ring of loops[pi]) for (let k = 0; k < ring.length; k++) if (ring[k].index === drop) ring[k] = { edge: edges[keep].id, sense, index: keep };
    const sgn = sense === 'forward' ? 1 : -1;
    usePiece1[keep] = pi; useSense1[keep] = sgn; useCount[keep] = 2;
    if (sgn > 0) fwdCount[keep]++; else revCount[keep]++;
    useCount[drop] = 0; fwdCount[drop] = 0; revCount[drop] = 0;
    n++;
  }
  return n;
}
