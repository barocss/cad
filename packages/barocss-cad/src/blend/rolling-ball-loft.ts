// Rolling-ball lofting, ring tool construction, and end-plane/contact helpers.
import { BrepError, buildBrep, type Brep } from '../brep/brep-core.js';
import { throwIfCancelled } from '../core/cancel.js';
import { basis, surfaceEvaluator } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { Curve, Point, Surface, XY } from '../types.js';
import {
  invertOn, norm, pointOn, sectionAt, sheetOf,
  type Section, type Sheet,
} from './rolling-ball-sheet.js';

/**
 * The derivative (per station index) of values around a ring at i, within its segment [a, b] (lofted indices between
 * two breaks, where the stations are evenly spaced: a chain vertex changes the spacing): five-point, central inside,
 * one-sided at the segment's ends (both O(h⁴)); three-point where the segment is shorter.
 */
function segmentDerivative(values: readonly (readonly number[])[], i: number, a: number, b: number, closed = true): number[] {
  const n = values.length, at = (k: number) => values[closed ? ((k % n) + n) % n : Math.max(0, Math.min(n - 1, k))], dim = at(i).length, out = Array(dim).fill(0);
  const w = (ks: number[], cs: number[], den: number) => { for (let j = 0; j < dim; j++) { let x = 0; ks.forEach((k, q) => { x += cs[q] * at(k)[j]; }); out[j] = x / den; } return out; };
  if (b - a >= 4) {
    if (i - 2 >= a && i + 2 <= b) return w([i - 2, i - 1, i + 1, i + 2], [1, -8, 8, -1], 12);
    if (i - a < 2) { const k = i - a, base = a; // forward from the segment's start (or one in)
      return k === 0 ? w([base, base + 1, base + 2, base + 3, base + 4], [-25, 48, -36, 16, -3], 12) : w([base, base + 1, base + 2, base + 3, base + 4], [-3, -10, 18, -6, 1], 12); }
    const k = b - i, base = b;
    return k === 0 ? w([base, base - 1, base - 2, base - 3, base - 4], [25, -48, 36, -16, 3], 12) : w([base, base - 1, base - 2, base - 3, base - 4], [3, 10, -18, 6, -1], 12);
  }
  if (b - a >= 2) {
    if (i === a) return w([a, a + 1, a + 2], [-3, 4, -1], 2);
    if (i === b) return w([b, b - 1, b - 2], [3, -4, 1], 2);
    return w([i - 1, i + 1], [-1, 1], 2);
  }
  return w([a, b], [-1, 1], 1);
}
/**
 * A C² cubic B-spline through values[i0..i1] (m = i1 − i0 spans, uniform interior knots, clamped ends), its end
 * tangents d[i0] and d[i1] (per index): its m + 3 poles. Solved by collocation at the knots (at most 16 poles).
 */
function splinePoles(values: readonly (readonly number[])[], d: readonly (readonly number[])[], i0: number, i1: number): number[][] {
  const n = values.length, V = (i: number) => values[i % n], m = i1 - i0, knots = splineKnots(m), dim = V(i0).length;
  const P: number[][] = Array.from({ length: m + 3 }, () => Array(dim).fill(0));
  // Ends: the end points, and the poles next to them from the end tangents (C'(0) = 3 (P1 − P0) / Δ, Δ = 1/m a span).
  P[0] = V(i0).slice(); P[m + 2] = V(i1).slice();
  // (Tangents per index, knots per patch: one index is 1/m of the knot range, so P1 = P0 + D/3 for any m.)
  P[1] = V(i0).map((x, j) => x + d[i0 % n][j] / 3);
  P[m + 1] = V(i1).map((x, j) => x - d[i1 % n][j] / 3);
  if (m === 1) return P.slice(0, 2).concat(P.slice(m + 1));
  // Interior: C(k/m) = V(i0 + k), k = 1 … m − 1, for poles 2 … m.
  const size = m - 1, A = Array.from({ length: size }, () => Array(size).fill(0)), B = Array.from({ length: size }, () => Array(dim).fill(0));
  for (let k = 1; k < m; k++) {
    const b = basis(knots, 3, m + 3, k / m), row = k - 1;
    for (let j = 0; j < dim; j++) B[row][j] = V(i0 + k)[j];
    b.values.forEach((w, q) => {
      const pole = b.start + q;
      if (pole >= 2 && pole <= m) A[row][pole - 2] += w;
      else for (let j = 0; j < dim; j++) B[row][j] -= w * P[pole][j];
    });
  }
  const X = solveDense(A, B);
  for (let k = 0; k < size; k++) P[k + 2] = X[k];
  return P;
}
/** Uniform interior knots on [0, 1], clamped. */
function splineKnots(spans: number): number[] {
  const k = [0, 0, 0, 0];
  for (let i = 1; i < spans; i++) k.push(i / spans);
  k.push(1, 1, 1, 1);
  return k;
}
/** X with A X = B (dense, partial pivoting; A square). */
export function solveDense(A: number[][], B: number[][]): number[][] {
  const n = A.length, a = A.map(r => r.slice()), b = B.map(r => r.slice());
  for (let k = 0; k < n; k++) {
    let p = k; for (let i = k + 1; i < n; i++) if (Math.abs(a[i][k]) > Math.abs(a[p][k])) p = i;
    [a[k], a[p]] = [a[p], a[k]]; [b[k], b[p]] = [b[p], b[k]];
    for (let i = k + 1; i < n; i++) { const f = a[i][k] / a[k][k]; if (!f) continue; for (let j = k; j < n; j++) a[i][j] -= f * a[k][j]; for (let j = 0; j < b[i].length; j++) b[i][j] -= f * b[k][j]; }
  }
  const x = b.map(r => r.map(() => 0));
  for (let i = n - 1; i >= 0; i--) for (let j = 0; j < b[i].length; j++) { let s = b[i][j]; for (let q = i + 1; q < n; q++) s -= a[i][q] * x[q][j]; x[i][j] = s / a[i][i]; }
  return x;
}

/** How closely the lofted sections follow the true ones: their largest distance at the stations between, and the worst contact. */
export interface LoftReport { readonly stations: number; readonly patches: number; readonly maxDeviationMM: number }

/**
 * The fillet tool from its stations (every other one lofted through, the others measure it), around a closed chain
 * (an even count) or along an open one (an odd count, ending at lofted stations, capped there by the end sections'
 * planes): five faces a patch, `${id}.face` the fillet's, `${id}.tool` the rest. `breaks`: lofted indices where the
 * patches break (where the contacts cross seams; an open loft's start is one).
 */
export function loftTool(sections: readonly Section[], id: string, breaks: readonly number[] = [0], closed = true): { brep: Brep; report: LoftReport; contactFaces: string[]; contactStations: number[]; patchDeviations: number[] } {
  const N = sections.length;
  if (closed ? N % 2 || N < 8 : N % 2 === 0 || N < 5) throw new BrepError('INPUT', `rolling ball: ${closed ? 'an even' : 'an odd'} count of at least ${closed ? 8 : 5} stations`);
  const used = sections.filter((_, i) => i % 2 === 0), between = sections.filter((_, i) => i % 2 === 1), n = used.length;
  // Per corner k (5) and the arc's middle (homogeneous), the values along the chain.
  const rows: number[][][] = [0, 1, 2, 3, 4].map(k => used.map(s => s.corners[k] as number[]));
  const mid = used.map(s => [s.mid[0] * s.w, s.mid[1] * s.w, s.mid[2] * s.w, s.w]);
  // (A G2 section's inner poles, each along the chain: the fillet a quartic across, weights 1, R10.5b.)
  const inner = used[0].poles ? used[0].poles.map((_, j) => used.map(s => s.poles![j] as number[])) : null;
  // Patches: between the breaks, each cut into pieces of at most 13 spans; an open loft ends at its last station.
  const per = 13, cuts = [...new Set(closed ? breaks : [0, ...breaks])].filter(c => closed || (c >= 0 && c < n - 1)).sort((x, y) => x - y), bounds: number[] = [];
  const end = closed ? cuts[0] + n : n - 1;
  for (let k = 0; k < cuts.length; k++) {
    const x = cuts[k], y = k + 1 < cuts.length ? cuts[k + 1] : end, pieces = Math.ceil((y - x) / per);
    for (let q = 0; q < pieces; q++) bounds.push(x + Math.round(q * (y - x) / pieces));
  }
  bounds.push(end);
  const patches = bounds.length - 1, marks = closed ? [...cuts, ...cuts.map(c => c + n), ...cuts.map(c => c - n)] : [...cuts, n - 1];
  // Each patch's end tangents, from its stretch between breaks.
  const segOf = (p: number): [number, number] => { let lo = -Infinity, hi = Infinity; for (const c of marks) { if (c <= bounds[p] && c > lo) lo = c; if (c >= bounds[p + 1] && c < hi) hi = c; } return [lo, hi]; };
  const vertices: { id: string; point: Point }[] = [], edges: { id: string; curve: Curve; vertices: [string, string] }[] = [], faces: { id: string; name: string; surface: Surface; sense: 'forward' | 'reversed'; loops: { kind: 'outer'; uses: { edge: string; sense: 'forward' | 'reversed' }[] }[] }[] = [];
  const nb = closed ? patches : patches + 1, bi = (b: number) => closed ? b % patches : b;
  // (A patch whose contact row stays at one point — the apex of a horn torus, where the ball rolls round an edge standing
  // square on a plane, R10.3a — has no edge there: its two faces meet that row in one vertex, a pole.)
  const same = (a: readonly number[], b: readonly number[]) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
  const pole = Array.from({ length: patches }, (_, p) => { for (let i = bounds[p]; i <= bounds[p + 1]; i++) if (!same(rows[4][i % n], rows[4][bounds[p] % n])) return false; return true; });
  const v4of = Array.from({ length: nb }, (_, b) => b);
  for (let b = 1; b < nb; b++) if (pole[b - 1]) v4of[b] = v4of[b - 1];
  if (closed && pole[patches - 1]) { const root = v4of[0]; for (let b = nb - 1; b >= 0 && (b === nb - 1 || pole[b]); b--) v4of[b] = root; }
  const vid = (k: number, b: number) => k === 4 ? `v4_${v4of[bi(b)]}` : `v${k}_${bi(b)}`;
  for (let b = 0; b < nb; b++) for (let k = 0; k < 5; k++) if (k !== 4 || v4of[b] === b) vertices.push({ id: vid(k, b), point: rows[k][bounds[b] % n] as Point });
  // Section edges at each bound: lines between corners k and k+1 (k < 4), the arc from corner 4 (T2) to 0 (T1).
  for (let b = 0; b < nb; b++) {
    const sc = used[bounds[b] % n];
    for (let k = 0; k < 4; k++) edges.push({ id: `s${k}_${b}`, curve: { kind: 'curve', id: `s${k}_${b}`, degree: 1, knots: [0, 0, 1, 1], controlPoints: [sc.corners[k], sc.corners[k + 1]], weights: [1, 1] }, vertices: [vid(k, b), vid(k + 1, b)] });
    edges.push({ id: `s4_${b}`, curve: sc.linear ? { kind: 'curve', id: `s4_${b}`, degree: 1, knots: [0, 0, 1, 1], controlPoints: [sc.corners[4], sc.corners[0]], weights: [1, 1] } : sc.poles ? { kind: 'curve', id: `s4_${b}`, degree: sc.poles.length + 1, knots: bezierKnots(sc.poles.length + 1), controlPoints: [sc.corners[4], ...sc.poles, sc.corners[0]], weights: [1, ...sc.poles.map(() => 1), 1] } : { kind: 'curve', id: `s4_${b}`, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [sc.corners[4], sc.mid, sc.corners[0]], weights: [1, sc.w, 1] }, vertices: [vid(4, b), vid(0, b)] });
  }
  // All 5 * patches side faces share the same cyclic (u, v) orientation around the lofted tube; compute one consistent
  // outward orientation from the fillet faces (k = 4, tested against ball centre near.c without a polygon-centroid
  // heuristic that can Möbius-flip acute dart sections, #5053).
  const pendingSideFaces: { id: string; name: string; surface: Surface; uses: { edge: string; sense: 'forward' | 'reversed' }[]; fillet: boolean; near: Section }[] = [];
  let filletOutVotes = 0;
  for (let p = 0; p < patches; p++) {
    const i0 = bounds[p], i1 = bounds[p + 1], spans = i1 - i0, knots = splineKnots(spans);
    const [sa, sb] = segOf(p), ends = (vals: number[][]) => { const d: number[][] = []; d[i0 % n] = segmentDerivative(vals, i0, sa, sb, closed).slice(); d[i1 % n] = segmentDerivative(vals, i1, sa, sb, closed).slice(); return d; };
    const along = [0, 1, 2, 3, 4].map(k => splinePoles(rows[k], ends(rows[k]), i0, i1) as Point[]);
    for (let k = 0; k < 5; k++) if (k !== 4 || !pole[p]) edges.push({ id: `a${k}_${p}`, curve: { kind: 'curve', id: `a${k}_${p}`, degree: 3, knots, controlPoints: along[k], weights: along[k].map(() => 1) }, vertices: [vid(k, p), vid(k, p + 1)] });
    const hm = splinePoles(mid, ends(mid), i0, i1), midPoles = hm.map(h => [h[0] / h[3], h[1] / h[3], h[2] / h[3]] as Point), midW = hm.map(h => h[3]);
    const near = used[(i0 + Math.floor(spans / 2)) % n];
    for (let k = 0; k < 5; k++) {
      // Face k: corner k to corner k+1 across (the fillet: corner 4 → mid → corner 0), along the patch.
      const fillet = k === 4, next = (k + 1) % 5, linear = !!used[0].linear;
      const innerRows = fillet && !linear && inner ? inner.map(rowsJ => splinePoles(rowsJ, ends(rowsJ), i0, i1) as Point[]) : null;
      const cps = fillet ? (linear ? [along[4], along[0]] : innerRows ? [along[4], ...innerRows, along[0]] : [along[4], midPoles, along[0]]) : [along[k], along[next]];
      const wts = fillet ? (linear ? [along[4].map(() => 1), along[0].map(() => 1)] : innerRows ? cps.map(r => r.map(() => 1)) : [along[4].map(() => 1), midW, along[0].map(() => 1)]) : [along[k].map(() => 1), along[next].map(() => 1)];
      const du = fillet ? cps.length - 1 : 1;
      const surface: Surface = { kind: 'surface', id: `f${k}_${p}`, degreeU: du, degreeV: 3, knotsU: bezierKnots(du), knotsV: knots, controlPoints: cps, weights: wts };
      // Its loop: along corner k, the section edge at the patch's end, back along corner k+1, the section edge at its
      // start — clockwise in (u, v), so about −(Su × Sv). Facing out along +(Su × Sv) (away from the section's middle),
      // the loop is turned and the face kept forward; otherwise the face is reversed.
      const uses = [{ edge: `a${k}_${p}`, sense: 'forward' as const }, { edge: `s${k}_${closed ? (p + 1) % patches : p + 1}`, sense: 'forward' as const }, { edge: `a${next}_${p}`, sense: 'reversed' as const }, { edge: `s${k}_${p}`, sense: 'reversed' as const }].filter(u => !(pole[p] && u.edge === `a4_${p}`));
      if (fillet) filletOutVotes += facesOut(surface, near, true) ? 1 : -1;
      pendingSideFaces.push({ id: `f${k}_${p}`, name: fillet ? `${id}.face` : k === 0 || k === 3 ? `${id}.wall` : `${id}.tool`, surface, uses, fillet, near });
    }
  }
  const tubeOut = filletOutVotes >= 0;
  for (const pf of pendingSideFaces) {
    // (The walls at the contacts are `${id}.wall`: a contact face, found by name after any clip.)
    faces.push({ id: pf.id, name: pf.name, surface: pf.surface, sense: tubeOut ? 'forward' : 'reversed', loops: [{ kind: 'outer', uses: tubeOut ? turned(pf.uses) : pf.uses }] });
  }
  // An open loft's caps: the end sections, in their planes, facing back at the start and on at the end.
  if (!closed) for (const [b, sign] of [[0, -1], [patches, 1]] as const) {
    const sc = used[bounds[b] % n], other = used[bounds[b] % n + (sign < 0 ? 1 : -1)], out = scale(sub(centroid(sc), centroid(other)), 1);
    let nrm = newell(sc.corners); if (dot(nrm, out) < 0) nrm = scale(nrm, -1);
    const uses = [0, 1, 2, 3, 4].map(k => ({ edge: `s${k}_${b}`, sense: 'forward' as const }));
    // (The loop T1 → … → T2 → arc → T1 runs about `newell(corners)`; turned when that points in.)
    const along = dot(newell(sc.corners), nrm) > 0;
    faces.push({ id: `c${b === 0 ? 0 : 1}`, name: `${id}.tool`, surface: planePatch(sc, nrm), sense: 'forward', loops: [{ kind: 'outer', uses: along ? uses : turned(uses) }] });
  }
  const brep = buildBrep({ source: { family: 'rolling-ball-tool', id }, vertices, edges, bodies: [{ id: `${id}_t`, kind: 'solid', shells: [{ id: `${id}_s`, closed: true, faces }] }] });
  // The deviation: each true section at the in-between stations against the lofted fillet — the distance of its
  // contacts and arc middle to the nearest point of it. (The grown points and corner lie on the tool's inner faces,
  // which the Boolean drops: where they turn into a corner's wedge, R10.3a, they bend more, and say nothing of the
  // fillet, D92.)
  let dev = 0;
  const patchDevs = new Array<number>(patches).fill(0);
  for (let i = 0; i < between.length; i++) {
    if ((i & 7) === 0) throwIfCancelled();
    const sc = between[i], ii = closed && i < bounds[0] ? i + n : i, p = bounds.findIndex((x, q) => q < patches && ii >= x && ii < bounds[q + 1]);
    if (p < 0) continue;
    const v = (ii - bounds[p] + 0.5) / (bounds[p + 1] - bounds[p]), fillet = faces[p * 5 + 4].surface;
    for (const [S, x, u] of [[fillet, sc.corners[4], 0], [fillet, sc.corners[0], 1], [fillet, arcMiddle(sc), 0.5]] as [Surface, Point, number][]) {
      const d = distanceTo(sheetOf(S, 'forward'), x, [u, v]);
      if (d > dev) dev = d;
      if (d > patchDevs[p]) patchDevs[p] = d;
    }
  }
  // The faces that meet the rounded faces along their contacts: the fillet and the walls at both contacts.
  const contactFaces = contactFacesOf(brep, id);
  return { brep, report: { stations: N, patches, maxDeviationMM: dev }, contactFaces, contactStations: bounds.slice(0, -1).map(index => 2 * (index % n)), patchDeviations: patchDevs };
}

/** Optional exact curved end carrier (cylinder, sphere, or cone) for open chains terminating on curved faces. */
export type EndSurface =
  | { readonly kind: 'cylinder'; readonly c: Point; readonly a: Point; readonly r: number; readonly inside: boolean }
  | { readonly kind: 'sphere'; readonly c: Point; readonly r: number; readonly inside: boolean }
  | { readonly kind: 'cone'; readonly c: Point; readonly a: Point; readonly r0: number; readonly slope: number; readonly cosHalf: number; readonly inside: boolean };
/** An end's plane (a point and its normal, plus optional curved carrier): an open chain run past that end goes on until its section clears it. */
export interface EndPlane { readonly o: Point; readonly n: Point; readonly surface?: EndSurface }
/** A tool's contact faces (ids): its fillet/chamfer and its walls (preserving matches after Boolean name deduplication `#k`). */
export function contactFacesOf(tool: Brep, id: string): string[] {
  return tool.faces.filter(f => {
    const base = (f.name ?? '').replace(/#\d+$/, '');
    return base === `${id}.face` || base === `${id}.wall`;
  }).map(f => f.id);
}
/** A loop's uses the other way round. */
const turned = (uses: readonly { edge: string; sense: 'forward' | 'reversed' }[]) => uses.slice().reverse().map(x => ({ edge: x.edge, sense: x.sense === 'forward' ? 'reversed' as const : 'forward' as const }));
const centroid = (s: Section): Point => scale(s.corners.reduce((x, y) => add(x, y), [0, 0, 0] as Point), 1 / s.corners.length);
/** A polygon's area normal (Newell). */
function newell(ps: readonly Point[]): Point {
  const n: Point = [0, 0, 0];
  for (let i = 0; i < ps.length; i++) { const a = ps[i], b = ps[(i + 1) % ps.length]; n[0] += (a[1] - b[1]) * (a[2] + b[2]); n[1] += (a[2] - b[2]) * (a[0] + b[0]); n[2] += (a[0] - b[0]) * (a[1] + b[1]); }
  return n;
}
/** A Bézier's clamped knots for degree p: p + 1 zeros, p + 1 ones. */
function bezierKnots(p: number): number[] { return [...Array(p + 1).fill(0), ...Array(p + 1).fill(1)]; }
/** A plane patch through a section, Su × Sv along n, covering it (and its arc) with room. */
export function planePatch(s: Section, nrm: Point): Surface {
  const n = unit(nrm), o = s.c, d = sub(s.corners[0], o), e1 = unit(sub(d, scale(n, dot(d, n)))), e2 = cross(n, e1), pts = [...s.corners, s.mid, ...(s.poles ?? [])];
  const reach = 2 * Math.max(...pts.map(p => len(sub(p, o)))) + 1, at = (u: number, v: number): Point => add(o, add(scale(e1, u), scale(e2, v)));
  return { kind: 'surface', id: 'cap', degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1], controlPoints: [[at(-reach, -reach), at(-reach, reach)], [at(reach, -reach), at(reach, reach)]], weights: [[1, 1], [1, 1]] };
}
/** The closed tool of a ring (loftTool, closed). */
export function ringTool(sections: readonly Section[], id: string, breaks: readonly number[] = [0]): { brep: Brep; report: LoftReport; contactFaces: string[] } { return loftTool(sections, id, breaks, true); }

/** The true arc's middle: r from the ball's centre towards the middle pole. */
export function arcMiddle(s: Section): Point { return sectionAt(s, 0.5); }
/** How far x lies from the surface: Gauss–Newton from (u, v). */
export function distanceTo(s: Sheet, x: Point, start: XY): number { const uv = invertOn(s, x, start); return len(sub(pointOn(s, ...uv), x)); }

/** Whether a tool face's Su × Sv at its middle points away from the middle of a section near it. */
export function facesOut(S: Surface, near: Section, fillet = false): boolean {
  const at = surfaceEvaluator(S), u0 = S.knotsU[S.degreeU], u1 = S.knotsU[S.controlPoints.length], v0 = S.knotsV[S.degreeV], v1 = S.knotsV[S.controlPoints[0].length];
  const um = (u0 + u1) / 2, vm = (v0 + v1) / 2, h = 1e-6, p0 = at(um, vm), n = cross(sub(at(um + h, vm), at(um - h, vm)), sub(at(um, vm + h), at(um, vm - h)));
  // (The fillet faces out of the tool towards the ball's centre: a G2 or full conic section passes close to the faces'
  // corner, on either side of the corners' centroid, R10.5b.)
  if (fillet) return dot(n, sub(near.c, p0)) > 0;
  const cen = scale(near.corners.reduce((x, y) => add(x, y), [0, 0, 0] as Point), 1 / 5);
  return dot(n, sub(p0, cen)) > 0;
}
