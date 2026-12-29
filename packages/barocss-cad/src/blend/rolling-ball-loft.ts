// Rolling-ball lofting, ring tool construction, and end-plane/contact helpers.
import { buildBrep, type AnalyticSurfaceDescriptor, type Brep, bilinearSurface, brepInput, isForward, brepOuterLoop, brepUse, brepSolidBody } from '../brep/brep-core.js';
import { analyticCylinder, analyticTorus } from '../brep/analytic-descriptor.js';
import { throwIfCancelled } from '../core/cancel.js';
import { basis, surfaceEvaluator, makeCurve, makeSurface } from '../core/math.js';
import { add, cross, dot, len, scale, solveDenseLinearMulti, sub, unit, dist, addScaled, clamp, neg, div3, reject3 } from '../core/vec3.js';
import type { Curve, Point, Surface, XY } from '../types.js';
import {
  invertOn, pointOn, sectionAt, sheetOf,
  type Section, type Sheet,
} from './rolling-ball-sheet.js';

/**
 * The derivative (per station index) of values around a ring at i, within its segment [a, b] (lofted indices between
 * two breaks, where the stations are evenly spaced: a chain vertex changes the spacing): five-point, central inside,
 * one-sided at the segment's ends (both O(h⁴)); three-point where the segment is shorter.
 */
function segmentDerivative(values: readonly (readonly number[])[], i: number, a: number, b: number, closed = true): number[] {
  const n = values.length, at = (k: number) => values[closed ? ((k % n) + n) % n : clamp(k, 0, n - 1)], dim = at(i).length, out = Array(dim).fill(0);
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
  return solveDenseLinearMulti(A, B, 0) ?? B.map(r => r.map(() => Number.NaN));
}

/** How closely the lofted sections follow the true ones: their largest distance at the stations between, and the worst contact. */
export interface LoftReport { readonly stations: number; readonly patches: number; readonly maxDeviationMM: number }

/**
 * The fillet tool from its stations (every other one lofted through, the others measure it), around a closed chain
 * (an even count) or along an open one (an odd count, ending at lofted stations, capped there by the end sections'
 * planes): five faces a patch, `${id}.face` the fillet's, `${id}.tool` the rest. `breaks`: lofted indices where the
 * patches break (where the contacts cross seams; an open loft's start is one).
 */
export function loftTool(sections: readonly Section[], id: string, breaks: readonly number[] = [0], closed = true, maxSpansPerPatch?: number): { brep: Brep; report: LoftReport; contactFaces: string[]; contactStations: number[]; patchDeviations: number[] } {
  const N = sections.length;
  if (closed ? N % 2 || N < 8 : N % 2 === 0 || N < 5) brepInput(`rolling ball: ${closed ? 'an even' : 'an odd'} count of at least ${closed ? 8 : 5} stations`);
  const used = sections.filter((_, i) => i % 2 === 0), between = sections.filter((_, i) => i % 2 === 1), n = used.length;
  // Per corner k (5) and the arc's middle (homogeneous), the values along the chain.
  const rows: number[][][] = [0, 1, 2, 3, 4].map(k => used.map(s => s.corners[k] as number[]));
  const mid = used.map(s => [s.mid[0] * s.w, s.mid[1] * s.w, s.mid[2] * s.w, s.w]);
  // (A G2 section's inner poles, each along the chain: the fillet a quartic across, weights 1, R10.5b.)
  const inner = used[0].poles ? used[0].poles.map((_, j) => used.map(s => s.poles![j] as number[])) : null;
  // Patches: between the breaks, each cut into pieces of at most `per` spans; an open loft ends at its last station.
  // Linear-section (chamfer) strips use up to 96 spans; high-station closed curved fillet rings (n > 260, i.e. >520 stations)
  // use up to 56 spans (59 poles <= 64) so smooth multi-station NURBS rings stay compact in downstream analytic Booleans
  // without changing patch counts on compact/open rings or relaxing tolerance (#5438, #6012).
  const per = maxSpansPerPatch ?? (used[0].linear ? 96 : (closed && n > 260) ? 56 : 13), cuts = [...new Set(closed ? breaks : [0, ...breaks])].filter(c => closed || (c >= 0 && c < n - 1)).sort((x, y) => x - y), bounds: number[] = [];
  const end = closed ? cuts[0] + n : n - 1;
  for (let k = 0; k < cuts.length; k++) {
    const x = cuts[k], y = k + 1 < cuts.length ? cuts[k + 1] : end, pieces = Math.ceil((y - x) / per);
    for (let q = 0; q < pieces; q++) bounds.push(x + Math.round(q * (y - x) / pieces));
  }
  bounds.push(end);
  const patches = bounds.length - 1, marks = closed ? [...cuts, ...cuts.map(c => c + n), ...cuts.map(c => c - n)] : [...cuts, n - 1];
  // Each patch's end tangents, from its stretch between breaks.
  const segOf = (p: number): [number, number] => { let lo = -Infinity, hi = Infinity; for (const c of marks) { if (c <= bounds[p] && c > lo) lo = c; if (c >= bounds[p + 1] && c < hi) hi = c; } return [lo, hi]; };
  const vertices: { id: string; point: Point }[] = [], edges: { id: string; curve: Curve; vertices: [string, string] }[] = [], faces: { id: string; name: string; surface: Surface; sense: 'forward' | 'reversed'; analytic?: AnalyticSurfaceDescriptor; loops: { kind: 'outer'; uses: { edge: string; sense: 'forward' | 'reversed' }[] }[] }[] = [];
  const nb = closed ? patches : patches + 1, bi = (b: number) => closed ? b % patches : b;
  // (A patch whose contact row stays at one point — the apex of a horn torus, where the ball rolls round an edge standing
  // square on a plane, R10.3a — has no edge there: its two faces meet that row in one vertex, a pole.)
  const same = (a: readonly number[], b: readonly number[]) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
  const pole = Array.from({ length: patches }, (_, p) => { for (let i = bounds[p]; i <= bounds[p + 1]; i++) if (!same(rows[4][i % n], rows[4][bounds[p] % n])) return false; return true; });
  const pole0 = Array.from({ length: patches }, (_, p) => { for (let i = bounds[p]; i <= bounds[p + 1]; i++) if (!same(rows[0][i % n], rows[0][bounds[p] % n])) return false; return true; });
  const v4of = Array.from({ length: nb }, (_, b) => b);
  for (let b = 1; b < nb; b++) if (pole[b - 1]) v4of[b] = v4of[b - 1];
  if (closed && pole[patches - 1]) { const root = v4of[0]; for (let b = nb - 1; b >= 0 && (b === nb - 1 || pole[b]); b--) v4of[b] = root; }
  const v0of = Array.from({ length: nb }, (_, b) => b);
  for (let b = 1; b < nb; b++) if (pole0[b - 1]) v0of[b] = v0of[b - 1];
  if (closed && pole0[patches - 1]) { const root = v0of[0]; for (let b = nb - 1; b >= 0 && (b === nb - 1 || pole0[b]); b--) v0of[b] = root; }
  const vid = (k: number, b: number) => k === 4 ? `v4_${v4of[bi(b)]}` : k === 0 ? `v0_${v0of[bi(b)]}` : `v${k}_${bi(b)}`;
  for (let b = 0; b < nb; b++) for (let k = 0; k < 5; k++) if ((k !== 4 || v4of[b] === b) && (k !== 0 || v0of[b] === b)) vertices.push({ id: vid(k, b), point: rows[k][bounds[b] % n] as Point });
  // Section edges at each bound: lines between corners k and k+1 (k < 4), the arc from corner 4 (T2) to 0 (T1).
  for (let b = 0; b < nb; b++) {
    const sc = used[bounds[b] % n];
    for (let k = 0; k < 4; k++) edges.push({ id: `s${k}_${b}`, curve: makeCurve(`s${k}_${b}`, 1, [0, 0, 1, 1], [sc.corners[k], sc.corners[k + 1]], [1, 1]), vertices: [vid(k, b), vid(k + 1, b)] });
    edges.push({ id: `s4_${b}`, curve: sc.linear ? makeCurve(`s4_${b}`, 1, [0, 0, 1, 1], [sc.corners[4], sc.corners[0]], [1, 1]) : sc.poles ? makeCurve(`s4_${b}`, sc.poles.length + 1, bezierKnots(sc.poles.length + 1), [sc.corners[4], ...sc.poles, sc.corners[0]], [1, ...sc.poles.map(() => 1), 1]) : makeCurve(`s4_${b}`, 2, [0, 0, 0, 1, 1, 1], [sc.corners[4], sc.mid, sc.corners[0]], [1, sc.w, 1]), vertices: [vid(4, b), vid(0, b)] });
  }
  // All 5 * patches side faces share the same cyclic (u, v) orientation around the lofted tube; compute one consistent
  // outward orientation from the fillet faces (k = 4, tested against ball centre near.c without a polygon-centroid
  // heuristic that can Möbius-flip acute dart sections, #5053).
  const pendingSideFaces: { id: string; name: string; surface: Surface; analytic?: AnalyticSurfaceDescriptor; uses: { edge: string; sense: 'forward' | 'reversed' }[]; fillet: boolean; near: Section }[] = [];
  let filletOutVotes = 0;
  for (let p = 0; p < patches; p++) {
    const i0 = bounds[p], i1 = bounds[p + 1], spans = i1 - i0, knots = splineKnots(spans);
    const [sa, sb] = segOf(p), ends = (vals: number[][]) => { const d: number[][] = []; d[i0 % n] = segmentDerivative(vals, i0, sa, sb, closed).slice(); d[i1 % n] = segmentDerivative(vals, i1, sa, sb, closed).slice(); return d; };
    const along = [0, 1, 2, 3, 4].map(k => splinePoles(rows[k], ends(rows[k]), i0, i1) as Point[]);
    // Recognize exact straight circular-cylinder fillet patches (constant cross-section translated linearly
    // along a straight axis) and emit compact degree 2x1 analytic cylinder faces instead of cubic strips (#5152).
    const linearSec = !!used[0].linear;
    let exactCyl: { origin: Point; axis: Point; radius: number; sStart: Section; sEnd: Section } | null = null;
    if (!pole[p] && !linearSec && !inner && spans >= 1) {
      const sStart = used[i0 % n], sEnd = used[i1 % n];
      const axisVec = sub(sEnd.c, sStart.c), axisLen = len(axisVec);
      const r0 = dist(sStart.corners[0], sStart.c), w0 = sStart.w;
      if (axisLen > 1e-9 && r0 > 1e-9 && w0 > 1e-9 && w0 < 1 - 1e-9) {
        const ax = div3(axisVec, axisLen);
        const coordScale = Math.max(1, Math.abs(sStart.c[0]), Math.abs(sStart.c[1]), Math.abs(sStart.c[2]), Math.abs(sEnd.c[0]), Math.abs(sEnd.c[1]), Math.abs(sEnd.c[2]));
        const tolCyl = Math.max(1e-9 * Math.max(1, axisLen, r0), 1e-11 * coordScale);
        const wTol = Math.max(1e-9, tolCyl / Math.max(1, 5 * r0));
        const checkStation = (sc: Section, t: number): boolean => {
          const cExp = addScaled(sStart.c, axisVec, t);
          if (dist(sc.c, cExp) > tolCyl) return false;
          if (Math.abs(sc.w - w0) > wTol) return false;
          if (dist(sc.corners[0], addScaled(sStart.corners[0], axisVec, t)) > tolCyl) return false;
          if (dist(sc.corners[4], addScaled(sStart.corners[4], axisVec, t)) > tolCyl) return false;
          if (dist(sc.mid, addScaled(sStart.mid, axisVec, t)) > tolCyl) return false;
          const v0 = sub(sc.corners[0], sc.c), v4 = sub(sc.corners[4], sc.c);
          return Math.abs(dot(v0, ax)) <= tolCyl && Math.abs(dot(v4, ax)) <= tolCyl
            && Math.abs(len(v0) - r0) <= tolCyl && Math.abs(len(v4) - r0) <= tolCyl;
        };
        let ok = true;
        for (let idx = i0; idx <= i1 && ok; idx++) {
          if (!checkStation(used[idx % n], (idx - i0) / spans)) ok = false;
        }
        for (let idx = i0; idx < i1 && ok; idx++) {
          const biIdx = idx % n;
          if (biIdx < between.length && !checkStation(between[biIdx], (idx - i0 + 0.5) / spans)) ok = false;
        }
        if (ok) exactCyl = { origin: sStart.c, axis: ax, radius: r0, sStart, sEnd };
      }
    }
    let exactTorus: { poleCorner: 0 | 4; arcCorner: 0 | 4; center: Point; axis: Point; radius: number; wU: number; wV: number; A: Point; midM: Point; midArc: Point; sStart: Section; sEnd: Section } | null = null;
    const torusPoleCorner: 0 | 4 | null = pole[p] && !pole0[p] ? 4 : pole0[p] && !pole[p] ? 0 : null;
    if (torusPoleCorner !== null && !linearSec && !inner && spans >= 1) {
      const arcCorner: 0 | 4 = torusPoleCorner === 4 ? 0 : 4;
      const sStart = used[i0 % n], sEnd = used[i1 % n];
      const A = sStart.corners[torusPoleCorner];
      const u0 = sub(sStart.c, A), u1 = sub(sEnd.c, A);
      const r0 = len(u0), r1 = len(u1), wU = sStart.w;
      const cr = cross(u0, u1), crLen = len(cr);
      if (r0 > 1e-9 && Math.abs(r1 - r0) <= 1e-9 * Math.max(1, r0) && wU > 1e-9 && wU < 1 - 1e-9 && crLen > 1e-9 * r0 * r0) {
        let ax = div3(cr, crLen);
        let e0 = div3(u0, r0), e1 = div3(u1, r1);
        const nStart = arcCorner === 0 ? sStart.nA : sStart.nB;
        const nEnd = arcCorner === 0 ? sEnd.nA : sEnd.nB;
        const tolT = 1e-7 * Math.max(1, r0);
        // Prefer the exact shared-face normal over cross(u0, u1) when the swept arc lies on a plane,
        // so off-origin Newton noise on the ~r-length corner vectors cannot tilt midArc out of the contact plane.
        if (nStart && nEnd && Math.abs(dot(nStart, nEnd)) > 1 - 1e-12 && Math.abs(dot(nStart, ax)) > 1 - 1e-6) {
          const candAx = dot(nStart, ax) >= 0 ? nStart : neg(nStart);
          const p0 = reject3(u0, candAx), p1 = reject3(u1, candAx);
          const rp0 = len(p0), rp1 = len(p1);
          if (rp0 > 1e-9 && rp1 > 1e-9 && Math.abs(rp0 - r0) <= tolT && Math.abs(rp1 - r0) <= tolT) {
            ax = candAx;
            e0 = div3(p0, rp0);
            e1 = div3(p1, rp1);
          }
        }
        const cosTheta = clamp(dot(e0, e1), -1, 1);
        if (cosTheta > -0.95) {
          const theta = Math.acos(cosTheta), wV = Math.cos(theta / 2);
          const d0 = sub(sStart.corners[arcCorner], A), dM = sub(sStart.mid, A);
          const h0 = dot(d0, ax), rad0 = dot(d0, e0);
          const hM = dot(dM, ax), radM = dot(dM, e0);
          const rTorus = Math.abs(h0) > 1e-9 && Math.abs(Math.abs(h0) - r0) <= tolT ? Math.abs(h0) : r0;
          const checkTorusStation = (sc: Section): boolean => {
            if (dist(sc.corners[torusPoleCorner], A) > tolT) return false;
            if (Math.abs(sc.w - wU) > 1e-7) return false;
            const u = sub(sc.c, A), ru = len(u);
            if (Math.abs(dot(u, ax)) > tolT || Math.abs(ru - r0) > tolT) return false;
            const er = div3(u, ru);
            if (dot(cross(e0, er), ax) < -1e-6 || dot(cross(er, e1), ax) < -1e-6) return false;
            const expArc = add(A, addScaled(scale(ax, h0), er, rad0));
            const expM = add(A, addScaled(scale(ax, hM), er, radM));
            return dist(sc.corners[arcCorner], expArc) <= tolT && dist(sc.mid, expM) <= tolT;
          };
          let ok = true;
          for (let idx = i0; idx <= i1 && ok; idx++) {
            if (!checkTorusStation(used[idx % n])) ok = false;
          }
          for (let idx = i0; idx < i1 && ok; idx++) {
            const biIdx = idx % n;
            if (biIdx < between.length && !checkTorusStation(between[biIdx])) ok = false;
          }
          if (ok) {
            const bis = unit(add(e0, e1));
            const midArc = add(A, addScaled(scale(ax, h0), bis, rad0 / wV));
            const midM = add(A, addScaled(scale(ax, hM), bis, radM / wV));
            exactTorus = { poleCorner: torusPoleCorner, arcCorner, center: A, axis: ax, radius: rTorus, wU, wV, A, midM, midArc, sStart, sEnd };
          }
        }
      }
    }
    for (let k = 0; k < 5; k++) if ((k !== 4 || !pole[p]) && (k !== 0 || !pole0[p])) {
      if (exactCyl && (k === 0 || k === 4)) {
        edges.push({ id: `a${k}_${p}`, curve: makeCurve(`a${k}_${p}`, 1, [0, 0, 1, 1], [exactCyl.sStart.corners[k], exactCyl.sEnd.corners[k]], [1, 1]), vertices: [vid(k, p), vid(k, p + 1)] });
      } else if (exactTorus && k === exactTorus.arcCorner) {
        edges.push({ id: `a${k}_${p}`, curve: makeCurve(`a${k}_${p}`, 2, [0, 0, 0, 1, 1, 1], [exactTorus.sStart.corners[k], exactTorus.midArc, exactTorus.sEnd.corners[k]], [1, exactTorus.wV, 1]), vertices: [vid(k, p), vid(k, p + 1)] });
      } else {
        edges.push({ id: `a${k}_${p}`, curve: makeCurve(`a${k}_${p}`, 3, knots, along[k], along[k].map(() => 1)), vertices: [vid(k, p), vid(k, p + 1)] });
      }
    }
    const hm = splinePoles(mid, ends(mid), i0, i1), midPoles = hm.map(h => [h[0] / h[3], h[1] / h[3], h[2] / h[3]] as Point), midW = hm.map(h => h[3]);
    const near = used[(i0 + Math.floor(spans / 2)) % n];
    for (let k = 0; k < 5; k++) {
      // Face k: corner k to corner k+1 across (the fillet: corner 4 → mid → corner 0), along the patch.
      const fillet = k === 4, next = (k + 1) % 5, linear = linearSec;
      let surface: Surface;
      let analytic: AnalyticSurfaceDescriptor | undefined;
      if (fillet && exactCyl) {
        const w0 = exactCyl.sStart.w;
        surface = makeSurface(`f${k}_${p}`, 2, 1, [0, 0, 0, 1, 1, 1], [0, 0, 1, 1], [
            [exactCyl.sStart.corners[4], exactCyl.sEnd.corners[4]],
            [exactCyl.sStart.mid, exactCyl.sEnd.mid],
            [exactCyl.sStart.corners[0], exactCyl.sEnd.corners[0]],
          ], [[1, 1], [w0, w0], [1, 1]]);
        analytic = analyticCylinder(exactCyl.origin, exactCyl.axis, exactCyl.radius, -1);
      } else if (fillet && exactTorus) {
        const { poleCorner, A, wU, wV, midM, midArc, sStart, sEnd } = exactTorus;
        const row4: Point[] = poleCorner === 4 ? [A, A, A] : [sStart.corners[4], midArc, sEnd.corners[4]];
        const row0: Point[] = poleCorner === 0 ? [A, A, A] : [sStart.corners[0], midArc, sEnd.corners[0]];
        surface = makeSurface(`f${k}_${p}`, 2, 2, [0, 0, 0, 1, 1, 1], [0, 0, 0, 1, 1, 1], [
            row4,
            [sStart.mid, midM, sEnd.mid],
            row0,
          ], [
            [1, wV, 1],
            [wU, wU * wV, wU],
            [1, wV, 1],
          ]);
        analytic = analyticTorus(exactTorus.center, exactTorus.axis, exactTorus.radius, exactTorus.radius, -1);
      } else {
        const innerRows = fillet && !linear && inner ? inner.map(rowsJ => splinePoles(rowsJ, ends(rowsJ), i0, i1) as Point[]) : null;
        const cps = fillet ? (linear ? [along[4], along[0]] : innerRows ? [along[4], ...innerRows, along[0]] : [along[4], midPoles, along[0]]) : [along[k], along[next]];
        const wts = fillet ? (linear ? [along[4].map(() => 1), along[0].map(() => 1)] : innerRows ? cps.map(r => r.map(() => 1)) : [along[4].map(() => 1), midW, along[0].map(() => 1)]) : [along[k].map(() => 1), along[next].map(() => 1)];
        const du = fillet ? cps.length - 1 : 1;
        surface = makeSurface(`f${k}_${p}`, du, 3, bezierKnots(du), knots, cps, wts);
      }
      // Its loop: along corner k, the section edge at the patch's end, back along corner k+1, the section edge at its
      // start — clockwise in (u, v), so about −(Su × Sv). Facing out along +(Su × Sv) (away from the section's middle),
      // the loop is turned and the face kept forward; otherwise the face is reversed.
      const uses = [brepUse(`a${k}_${p}`, 'forward'), brepUse(`s${k}_${closed ? (p + 1) % patches : p + 1}`, 'forward'), brepUse(`a${next}_${p}`, 'reversed'), brepUse(`s${k}_${p}`, 'reversed')].filter(u => !(pole[p] && u.edge === `a4_${p}`) && !(pole0[p] && u.edge === `a0_${p}`));
      if (fillet) filletOutVotes += facesOut(surface, near, true) ? 1 : -1;
      pendingSideFaces.push({ id: `f${k}_${p}`, name: fillet ? `${id}.face` : k === 0 || k === 3 ? `${id}.wall` : `${id}.tool`, surface, analytic, uses, fillet, near });
    }
  }
  const tubeOut = filletOutVotes >= 0;
  for (const pf of pendingSideFaces) {
    // (The walls at the contacts are `${id}.wall`: a contact face, found by name after any clip.)
    faces.push({ id: pf.id, name: pf.name, surface: pf.surface, ...(pf.analytic ? { analytic: pf.analytic } : {}), sense: tubeOut ? 'forward' : 'reversed', loops: [brepOuterLoop(tubeOut ? turned(pf.uses) : pf.uses)] });
  }
  // An open loft's caps: the end sections, in their planes, facing back at the start and on at the end.
  if (!closed) for (const [b, sign] of [[0, -1], [patches, 1]] as const) {
    const sc = used[bounds[b] % n], other = used[bounds[b] % n + (sign < 0 ? 1 : -1)], out = scale(sub(centroid(sc), centroid(other)), 1);
    let nrm = newell(sc.corners); if (dot(nrm, out) < 0) nrm = neg(nrm);
    const uses = [0, 1, 2, 3, 4].map(k => (brepUse(`s${k}_${b}`, 'forward')));
    // (The loop T1 → … → T2 → arc → T1 runs about `newell(corners)`; turned when that points in.)
    const along = dot(newell(sc.corners), nrm) > 0;
    faces.push({ id: `c${b === 0 ? 0 : 1}`, name: `${id}.tool`, surface: planePatch(sc, nrm), sense: 'forward', loops: [brepOuterLoop(along ? uses : turned(uses))] });
  }
  const brep = buildBrep({ source: { family: 'rolling-ball-tool', id }, vertices, edges, bodies: [brepSolidBody(`${id}_t`, [{ id: `${id}_s`, closed: true, faces }])] });
  // The deviation: each true section at the in-between stations against the lofted fillet — the distance of its
  // contacts and arc middle to the nearest point of it. (The grown points and corner lie on the tool's inner faces,
  // which the Boolean drops: where they turn into a corner's wedge, R10.3a, they bend more, and say nothing of the
  // fillet, D92.)
  let dev = 0;
  const patchDevs = new Array<number>(patches).fill(0);
  const filletSheets = Array.from({ length: patches }, (_, p) => sheetOf(faces[p * 5 + 4].surface, 'forward'));
  for (let i = 0; i < between.length; i++) {
    if ((i & 7) === 0) throwIfCancelled();
    const sc = between[i], ii = closed && i < bounds[0] ? i + n : i, p = bounds.findIndex((x, q) => q < patches && ii >= x && ii < bounds[q + 1]);
    if (p < 0) continue;
    const v = (ii - bounds[p] + 0.5) / (bounds[p + 1] - bounds[p]), filletSheet = filletSheets[p];
    for (const [x, u] of [[sc.corners[4], 0], [sc.corners[0], 1], [arcMiddle(sc), 0.5]] as [Point, number][]) {
      const d = distanceTo(filletSheet, x, [u, v]);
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
const turned = (uses: readonly { edge: string; sense: 'forward' | 'reversed' }[]) => uses.slice().reverse().map(x => ({ edge: x.edge, sense: isForward(x) ? 'reversed' as const : 'forward' as const }));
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
  const n = unit(nrm), o = s.c, d = sub(s.corners[0], o), e1 = unit(reject3(d, n)), e2 = cross(n, e1), pts = [...s.corners, s.mid, ...(s.poles ?? [])];
  const reach = 2 * Math.max(...pts.map(p => dist(p, o))) + 1, at = (u: number, v: number): Point => add(o, addScaled(scale(e1, u), e2, v));
  return bilinearSurface('cap', at(-reach, -reach), at(-reach, reach), at(reach, -reach), at(reach, reach));
}
/** The closed tool of a ring (loftTool, closed). */
export function ringTool(sections: readonly Section[], id: string, breaks: readonly number[] = [0]): { brep: Brep; report: LoftReport; contactFaces: string[] } { return loftTool(sections, id, breaks, true); }

/** The true arc's middle: r from the ball's centre towards the middle pole. */
export function arcMiddle(s: Section): Point { return sectionAt(s, 0.5); }
/** How far x lies from the surface: Gauss–Newton from (u, v). */
export function distanceTo(s: Sheet, x: Point, start: XY): number { const uv = invertOn(s, x, start); return dist(pointOn(s, ...uv), x); }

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
