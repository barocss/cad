import type { Brep } from './brep-core.js';
import { type CurveRegion2, type CurveSegment2, segAt as segAtAny } from './curved-arrangement.js';
import { dot, scale, sub, add, cross, dist, dotSub, dist2, len, clamp, unitCross } from '../core/vec3.js';
import { type Curve3, type P3, type Surf, TWO_PI, nurbsParam, wrap } from './analytic-surface.js';
import { INNER_QUARTERS, curve3, midOf, offSurface, onCurve, pointOf } from './boolean-geometry.js';
import { SpatialHash3 } from '../core/bvh.js';
import { makeCurve, makeSurface, surfaceDomain, surfaceEvaluator } from '../core/math.js';
import { type Revolution, revolutionOf } from '../nurbs/surfaces/surface-revolution.js';
import { circleOf } from './brep-tessellate.js';
import type { Curve, Surface, XY } from '../types.js';

import { appendToMapArray } from '../core/kernel-ssot-utils.js';

import { isLineCurve, isForward, senseSign } from './brep-core.js';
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

function pointToSegDist3(x: P3, a: P3, b: P3): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const l2 = dx * dx + dy * dy + dz * dz;
  const t = l2 > 0 ? clamp(((x[0] - a[0]) * dx + (x[1] - a[1]) * dy + (x[2] - a[2]) * dz) / l2, 0, 1) : 0;
  return Math.hypot(x[0] - a[0] - t * dx, x[1] - a[1] - t * dy, x[2] - a[2] - t * dz);
}

function sameRevolutionCarrier(r0: Revolution, r1: Revolution, size: number): boolean {
  const flip = dot(r0.a, r1.a) < 0 ? -1 : 1;
  if (Math.abs(Math.abs(dot(r0.a, r1.a)) - 1) > 1e-9) return false;
  if (len(cross(sub(r1.c, r0.c), r0.a)) > 1e-7 * size) return false;
  const dh = dotSub(r1.c, r0.c, r0.a);
  const p0 = r0.profile, p1 = r1.profile;
  if (p0.kind !== p1.kind) return false;
  const ptTol = 1e-7 * size;
  if (p0.kind === 'arc' && p1.kind === 'arc') {
    const c1: XY = [p1.c[0], dh + flip * p1.c[1]];
    return Math.hypot(c1[0] - p0.c[0], c1[1] - p0.c[1]) <= ptTol && Math.abs(p1.r - p0.r) <= ptTol;
  }
  if (p0.kind === 'line' && p1.kind === 'line') {
    const a1: XY = [p1.p[0], dh + flip * p1.p[1]];
    const b1: XY = [p1.q[0], dh + flip * p1.q[1]];
    const d0 = [p0.q[0] - p0.p[0], p0.q[1] - p0.p[1]];
    const l0 = Math.hypot(d0[0], d0[1]);
    if (!(l0 > 1e-12)) return false;
    const distLine = (q: XY) => Math.abs((q[0] - p0.p[0]) * d0[1] - (q[1] - p0.p[1]) * d0[0]) / l0;
    const d1 = [b1[0] - a1[0], b1[1] - a1[1]];
    const l1 = Math.hypot(d1[0], d1[1]);
    if (!(l1 > 1e-12)) return false;
    const cosAng = Math.abs((d0[0] * d1[0] + d0[1] * d1[1]) / (l0 * l1));
    return cosAng >= 1 - 1e-9 && distLine(a1) <= ptTol && distLine(b1) <= ptTol;
  }
  return false;
}

function projectSurfaceUV(S: Surface, pt: P3, grid: number, maxIter: number, hScale: number): { dist: number; normal: P3 | null } {
  const { u: U, v: V } = surfaceDomain(S);
  const at = surfaceEvaluator(S);
  const u0 = U[0], u1 = U[1], v0 = V[0], v1 = V[1];
  const duSpan = Math.max(1e-12, u1 - u0), dvSpan = Math.max(1e-12, v1 - v0);
  let bestU = 0.5 * (u0 + u1), bestV = 0.5 * (v0 + v1), bestD2 = Infinity;
  for (let i = 0; i <= grid; i++) {
    const u = u0 + (u1 - u0) * (i / grid);
    for (let j = 0; j <= grid; j++) {
      const v = v0 + (v1 - v0) * (j / grid);
      const d2 = dist2(at(u, v), pt);
      if (d2 < bestD2) { bestD2 = d2; bestU = u; bestV = v; }
    }
  }
  let u = bestU, v = bestV;
  const hu = hScale * (u1 - u0), hv = hScale * (v1 - v0);
  for (let it = 0; it < maxIter; it++) {
    const q = at(u, v), r = sub(pt, q), d2 = dot(r, r);
    if (d2 < bestD2) bestD2 = d2;
    const ua = Math.min(u1, u + hu), ub = Math.max(u0, u - hu);
    const va = Math.min(v1, v + hv), vb = Math.max(v0, v - hv);
    const du = scale(sub(at(ua, v), at(ub, v)), 1 / (ua - ub));
    const dv = scale(sub(at(u, va), at(u, vb)), 1 / (va - vb));
    const g11 = dot(du, du), g12 = dot(du, dv), g22 = dot(dv, dv);
    const det = g11 * g22 - g12 * g12;
    if (!(Math.abs(det) > 1e-300)) break;
    const r1 = dot(r, du), r2 = dot(r, dv);
    const nu = clamp(u + (r1 * g22 - r2 * g12) / det, u0, u1);
    const nv = clamp(v + (g11 * r2 - g12 * r1) / det, v0, v1);
    const step = Math.abs(nu - u) / duSpan + Math.abs(nv - v) / dvSpan;
    u = nu; v = nv;
    if (step < 1e-14) break;
  }
  const finalD = Math.sqrt(Math.min(bestD2, dist2(at(u, v), pt)));
  const ua = Math.min(u1, u + hu), ub = Math.max(u0, u - hu);
  const va = Math.min(v1, v + hv), vb = Math.max(v0, v - hv);
  const n = cross(sub(at(ua, v), at(ub, v)), sub(at(u, va), at(u, vb)));
  const nl = len(n);
  return { dist: finalD, normal: nl > 1e-15 ? scale(n, 1 / nl) : null };
}

function extendRevolutionSurface(S: Surface, rev: Revolution, size: number, eCutCurve: Curve3): Surface | null {
  if (!rev.patch) return null;
  let along: 0 | 1 | -1 = -1;
  for (const dir of [0, 1] as const) {
    const deg = dir === 0 ? S.degreeU : S.degreeV;
    if (deg !== 2) continue;
    const rows = dir === 0 ? S.controlPoints[0].map((_, j) => S.controlPoints.map(r => r[j])) : S.controlPoints;
    const wts = dir === 0 ? S.weights[0].map((_, j) => S.weights.map(r => r[j])) : S.weights;
    const knots = dir === 0 ? S.knotsU : S.knotsV;
    const circles = rows.map((cps, j) => cps.every(q => len(sub(q as P3, cps[0] as P3)) < 1e-9 * size) ? 'pole' as const
      : circleOf(makeCurve('r', 2, knots.slice(), cps, wts[j].map(w => w / wts[j][0]))));
    if (circles.some(c => c === null)) continue;
    const real = circles.filter((c): c is NonNullable<ReturnType<typeof circleOf>> => !!c && c !== 'pole');
    if (!real.length) continue;
    if (real.every(q => len(cross(unitCross(q.e1, q.e2), rev.a)) < 1e-9 && len(cross(sub(q.c, rev.c), rev.a)) < 1e-7 * size)) {
      along = dir;
      break;
    }
  }
  if (along < 0) return null;
  const rows = along === 0 ? S.controlPoints[0].map((_, j) => S.controlPoints.map(r => r[j])) : S.controlPoints;
  const wts = along === 0 ? S.weights[0].map((_, j) => S.weights.map(r => r[j])) : S.weights;
  const refRow = rows.findIndex(cps => cps.some(q => len(sub(q as P3, cps[0] as P3)) >= 1e-9 * size));
  if (refRow < 0) return null;
  const row0 = rows[refRow];
  const d0 = sub(row0[0] as P3, rev.c), d1 = sub(row0[1] as P3, rev.c);
  const perp0 = sub(d0, scale(rev.a, dot(d0, rev.a)));
  const perp1 = sub(d1, scale(rev.a, dot(d1, rev.a)));
  const ccw = dot(cross(perp0, perp1), rev.a) >= 0 ? 1 : -1;
  const thAtCol0 = Math.atan2(dot(perp0, rev.e2), dot(perp0, rev.e1));
  const thLoOrig = rev.patch.th0;
  const thHiOrig = rev.patch.th0 + rev.patch.span;
  const thMid = 0.5 * (thLoOrig + thHiOrig);
  let newLo = thLoOrig, newHi = thHiOrig;
  for (let k = 0; k <= 32; k++) {
    const pt = pointOf(eCutCurve, k / 32);
    const d = sub(pt, rev.c), pRad = sub(d, scale(rev.a, dot(d, rev.a)));
    if (len(pRad) <= 1e-9 * size) continue;
    const raw = Math.atan2(dot(pRad, rev.e2), dot(pRad, rev.e1));
    const uTh = thMid + wrap(raw - thMid);
    if (uTh < thMid - Math.PI * 0.99 || uTh > thMid + Math.PI * 0.99) return null;
    if (uTh < newLo) newLo = uTh;
    if (uTh > newHi) newHi = uTh;
  }
  const margin = 1e-7;
  if (newLo < thLoOrig) newLo -= margin;
  if (newHi > thHiOrig) newHi += margin;
  const totalSpan = newHi - newLo;
  if (!(totalSpan > 0 && totalSpan < TWO_PI - 1e-5)) return null;
  const spans = Math.max(1, Math.ceil(totalSpan / (Math.PI / 2) - 1e-12));
  const startAngle = ccw > 0 ? newLo : newHi;
  const dt = (ccw * totalSpan) / spans;
  const wArc = Math.cos(Math.abs(dt) * 0.5);
  const arcKnots = [0, 0, 0];
  for (let s = 1; s < spans; s++) arcKnots.push(s / spans, s / spans);
  arcKnots.push(1, 1, 1);
  const rotateAboutAxis = (p: P3, angDelta: number, radScale: number): P3 => {
    const rel = sub(p, rev.c), axial = dot(rel, rev.a), rad = sub(rel, scale(rev.a, axial));
    const rl = len(rad);
    if (rl <= 1e-12 * size) return [p[0], p[1], p[2]];
    const c = Math.cos(angDelta), si = Math.sin(angDelta);
    const rotRad = add(scale(rad, c), scale(cross(rev.a, rad), si));
    return add(rev.c, add(scale(rev.a, axial), scale(rotRad, radScale)));
  };
  const newRows: P3[][] = new Array(rows.length);
  const newWts: number[][] = new Array(rows.length);
  for (let j = 0; j < rows.length; j++) {
    const pStart = rows[j][0] as P3, wStart = wts[j][0];
    const rowPts: P3[] = [rotateAboutAxis(pStart, startAngle - thAtCol0, 1)];
    const rowW: number[] = [wStart];
    for (let s = 0; s < spans; s++) {
      const midAng = startAngle + dt * (s + 0.5);
      const endAng = startAngle + dt * (s + 1);
      rowPts.push(rotateAboutAxis(pStart, midAng - thAtCol0, 1 / wArc));
      rowW.push(wStart * wArc);
      rowPts.push(rotateAboutAxis(pStart, endAng - thAtCol0, 1));
      rowW.push(wStart);
    }
    newRows[j] = rowPts;
    newWts[j] = rowW;
  }
  if (along === 1) {
    return makeSurface(S.id, S.degreeU, 2, [...S.knotsU], arcKnots, newRows, newWts);
  }
  const nArc = newRows[0].length;
  const cpT: P3[][] = Array.from({ length: nArc }, (_, i) => newRows.map(r => r[i]));
  const wtT: number[][] = Array.from({ length: nArc }, (_, i) => newWts.map(r => r[i]));
  return makeSurface(S.id, 2, S.degreeV, arcKnots, [...S.knotsV], cpT, wtT);
}

/**
 * Eliminates D102 2-edge seam-lens slivers (e.g. a curved intersection bowing < 1% of its chord across the artificial
 * π-seam of a cone/sphere/torus/cylinder, #5114) by extending the sibling half-patch across the sliver and moving the
 * shared seam edge directly onto the exact intersection curve — zero geometry approximation and zero tolerance inflation.
 */
export function collapseSameSurfaceSeamLenses(
  pieces: readonly { readonly face: { readonly surf: Surf }; readonly out: 1 | -1 }[],
  frozenAt: ({ readonly face: { readonly surface: Surface | unknown; readonly sense: 'forward' | 'reversed' } } | null)[],
  edges: readonly { readonly id: string; readonly v: readonly [number, number] }[],
  loops: { edge: string; edgeIndex: number; sense: 'forward' | 'reversed'; index: number }[][][],
  useCount: Int32Array,
  usePiece0: Int32Array,
  usePiece1: Int32Array,
  useSense0: Int8Array,
  useSense1: Int8Array,
  fwdCount: Int32Array,
  revCount: Int32Array,
  droppedSpurPieces: Set<number>,
  extendedSurfaces: Map<number, { surface: Surface; sense: 'forward' | 'reversed' }>,
  curveOf: (e: number) => Curve3,
  baseEdgeTol: number,
  origSurfaceOf: (pi: number) => { surface: Surface; sense: 'forward' | 'reversed' } | null,
): number {
  let collapsed = 0;
  for (let pi = 0; pi < pieces.length; pi++) {
    if (pieces.length - droppedSpurPieces.size <= 1) break;
    if (frozenAt[pi] || droppedSpurPieces.has(pi)) continue;
    const fl = loops[pi];
    if (fl.length !== 1 || fl[0].length !== 2) continue;
    const c0 = fl[0][0], c1 = fl[0][1];
    const eA = c0.index, eB = c1.index;
    if (eA === eB || useCount[eA] !== 2 || useCount[eB] !== 2) continue;
    const va0 = edges[eA].v[0], va1 = edges[eA].v[1];
    if (va0 === va1) continue;
    const vb0 = edges[eB].v[0], vb1 = edges[eB].v[1];
    if (!((va0 === vb0 && va1 === vb1) || (va0 === vb1 && va1 === vb0))) continue;
    const kA = curveOf(eA), kB = curveOf(eB);
    const p0 = pointOf(kA, 0), p1 = pointOf(kA, 1), chord = dist(p0, p1);
    if (!(chord > 0)) continue;
    const polyB: P3[] = new Array(65);
    for (let s = 0; s <= 64; s++) polyB[s] = pointOf(kB, s / 64);
    let maxGap = 0;
    for (let s = 1; s < 16; s++) {
      const x = pointOf(kA, s / 16);
      let best = Infinity;
      for (let j = 0; j < 64; j++) {
        const d = pointToSegDist3(x, polyB[j], polyB[j + 1]);
        if (d < best) best = d;
      }
      if (best > maxGap) maxGap = best;
      if (maxGap >= 1e-2 * chord) break;
    }
    if (maxGap >= 1e-2 * chord) continue;

    for (const [eSeam, eCut, cutUse] of [[eA, eB, c1], [eB, eA, c0]] as const) {
      const pSibling = usePiece0[eSeam] === pi ? usePiece1[eSeam] : usePiece0[eSeam];
      const pOther = usePiece0[eCut] === pi ? usePiece1[eCut] : usePiece0[eCut];
      if (pSibling === pi || pOther === pi || pSibling === pOther || droppedSpurPieces.has(pSibling)) continue;
      if (loops[pSibling].some(r => r.some(u => u.index === eCut))) continue;
      const sSliv = pieces[pi].face.surf, sSib = pieces[pSibling].face.surf;
      const kCut = curveOf(eCut);
      let acceptedExt: { surface: Surface; sense: 'forward' | 'reversed' } | null = null;
      let accepted = false;
      if (sSliv.kind === 'cylinder' && sSib.kind === 'cylinder') {
        const size = Math.max(1, sSib.r);
        if (
          Math.abs(Math.abs(dot(sSliv.a, sSib.a)) - 1) <= 1e-9
          && len(cross(sub(sSliv.c, sSib.c), sSib.a)) <= 1e-7 * size
          && Math.abs(sSliv.r - sSib.r) <= 1e-7 * size
          && sSliv.s * pieces[pi].out === sSib.s * pieces[pSibling].out
        ) {
          let ok = true;
          for (let s = 0; s <= 16; s++) {
            if (offSurface(pieces[pSibling].face, pointOf(kCut, s / 16), baseEdgeTol) > baseEdgeTol) { ok = false; break; }
          }
          accepted = ok;
        }
      } else if (sSliv.kind === 'nurbs' && sSib.kind === 'nurbs') {
        const curSibInfo = extendedSurfaces.get(pSibling) ?? origSurfaceOf(pSibling);
        const curSlivInfo = extendedSurfaces.get(pi) ?? origSurfaceOf(pi);
        if (curSibInfo && curSlivInfo) {
          const sibSurf = curSibInfo.surface, slivSurf = curSlivInfo.surface;
          const size = Math.max(1, sSliv.size, sSib.size);
          const revSliv = sSliv.rev ?? revolutionOf(slivSurf, size + 1);
          const revSib = revolutionOf(sibSurf, size + 1);
          if (revSliv && revSib && sameRevolutionCarrier(revSib, revSliv, size)) {
            const xMid = pointOf(curveOf(eSeam), 0.5);
            const nSlivRaw = projectSurfaceUV(slivSurf, xMid, 8, 20, 1e-6).normal;
            const nSibRaw = projectSurfaceUV(sibSurf, xMid, 8, 20, 1e-6).normal;
            const nSliv = nSlivRaw ? scale(nSlivRaw, curSlivInfo.sense === 'forward' ? 1 : -1) : null;
            const nSib = nSibRaw ? scale(nSibRaw, curSibInfo.sense === 'forward' ? 1 : -1) : null;
            if (nSliv && nSib && dot(nSliv, nSib) >= 1 - 1e-6) {
              const ext = extendRevolutionSurface(sibSurf, revSib, size, kCut);
              if (ext) {
                const { u: U0, v: V0 } = surfaceDomain(sibSurf);
                const pTest = surfaceEvaluator(sibSurf)(0.5 * (U0[0] + U0[1]), 0.5 * (V0[0] + V0[1]));
                const nOrig = projectSurfaceUV(sibSurf, pTest, 8, 20, 1e-6).normal;
                const nExt = projectSurfaceUV(ext, pTest, 8, 20, 1e-6).normal;
                if (revolutionOf(ext, size + 1) && nOrig && nExt && dot(nOrig, nExt) >= 1 - 1e-6) {
                  let ok = true;
                  for (let s = 0; s <= 16; s++) {
                    if (projectSurfaceUV(ext, pointOf(kCut, s / 16), 12, 30, 1e-7).dist > baseEdgeTol) { ok = false; break; }
                  }
                  if (ok) {
                    for (const ring of loops[pSibling]) {
                      for (const u of ring) {
                        if (u.index === eSeam) continue;
                        const kOther = curveOf(u.index);
                        for (let s = 0; s <= 8; s++) {
                          if (projectSurfaceUV(ext, pointOf(kOther, s / 8), 12, 30, 1e-7).dist > baseEdgeTol) { ok = false; break; }
                        }
                        if (!ok) break;
                      }
                      if (!ok) break;
                    }
                  }
                  if (ok) {
                    acceptedExt = { surface: ext, sense: curSibInfo.sense };
                    accepted = true;
                  }
                }
              }
            }
          }
        }
      }
      if (!accepted) continue;
      if (acceptedExt) {
        extendedSurfaces.set(pSibling, acceptedExt);
        frozenAt[pSibling] = null;
      }
      const newSense = cutUse.sense;
      const newSgn = senseSign(newSense);
      let replaced = false;
      for (const ring of loops[pSibling]) {
        for (let k = 0; k < ring.length; k++) {
          if (ring[k].index === eSeam) {
            ring[k] = { edge: edges[eCut].id, edgeIndex: -1, sense: newSense, index: eCut };
            replaced = true;
            break;
          }
        }
        if (replaced) break;
      }
      if (!replaced) continue;
      useCount[eSeam] = 0;
      fwdCount[eSeam] = 0;
      revCount[eSeam] = 0;
      if (usePiece0[eCut] === pi) {
        const prevSgn = useSense0[eCut];
        if (prevSgn > 0) fwdCount[eCut]--; else revCount[eCut]--;
        usePiece0[eCut] = pSibling;
        useSense0[eCut] = newSgn;
        if (newSgn > 0) fwdCount[eCut]++; else revCount[eCut]++;
      } else {
        const prevSgn = useSense1[eCut];
        if (prevSgn > 0) fwdCount[eCut]--; else revCount[eCut]--;
        usePiece1[eCut] = pSibling;
        useSense1[eCut] = newSgn;
        if (newSgn > 0) fwdCount[eCut]++; else revCount[eCut]++;
      }
      loops[pi].length = 0;
      droppedSpurPieces.add(pi);
      collapsed++;
      break;
    }
  }
  return collapsed;
}
