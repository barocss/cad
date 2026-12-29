import { isFrom, kernelRefusal, type KernelError } from '../core/barocss-error.js';
import { evaluateNurbs2D1, nurbs2Domain, restrictNurbs2Interval, type NurbsCurve2 } from '../nurbs/curves/nurbs-subcurve-2d.js';
import type { XY } from '../types.js';
import { clamp } from '../core/vec3.js';
/** Optional zero-allocation evaluator & exact Green's area callback attached to tabulated/B-spline domain curves. */
export type CurveEval2 = ((t: number) => XY) & {
  readonly into?: (t: number, out: [number, number]) => void;
  readonly area?: (t0: number, t1: number) => number | undefined;
};
/**
 * A line from a to b, or an arc about c with radius r from angle t0 through the signed sweep. `tag`
 * (optional) names where the segment came from; pieces of it keep the tag through every Boolean.
 */
export type CurveSegment2 =
  | { readonly kind: 'line'; readonly a: XY; readonly b: XY; readonly tag?: string }
  | { readonly kind: 'arc'; readonly c: XY; readonly r: number; readonly t0: number; readonly sweep: number; readonly tag?: string }
  /** f over t0 → t1 (either order); `src` (optional) is the same curve in 3D, on the same parameter. */
  | { readonly kind: 'curve'; readonly f: CurveEval2; readonly t0: number; readonly t1: number; readonly tag?: string; readonly src?: (t: number) => readonly [number, number, number]; readonly nurbs?: NurbsCurve2 };
/** A region: closed rings (material on the left: outer counter-clockwise, holes clockwise). */
export type CurveRegion2 = { readonly outer: readonly CurveSegment2[]; readonly holes: readonly (readonly CurveSegment2[])[] };
/** Outer boundary followed by any hole rings of a 2D curve region. */
export function regionRings(region: CurveRegion2): readonly (readonly CurveSegment2[])[] {
  return region.holes.length === 0 ? [region.outer] : [region.outer, ...region.holes];
}
export type CurveBooleanOperation = 'union' | 'intersection' | 'difference' | 'xor';
/** This module's refusal (R7.3a batch 2: the CurvedArrangementError class folded, D279): a BarocssError, `details.source` 'curved-arrangement'. */
export const curvedArrangementError = (detail: string) => kernelRefusal('curved-arrangement', 'CURVED_ARRANGEMENT', 'Curved arrangement: ' + detail) as KernelError & { readonly code: 'CURVED_ARRANGEMENT' };
/** Whether something thrown is this module's refusal. */
export const isCurvedArrangementError = (e: unknown): e is KernelError & { readonly code: 'CURVED_ARRANGEMENT' } => isFrom<'CURVED_ARRANGEMENT'>(e, 'curved-arrangement');

export const TWO_PI = 2 * Math.PI;
export type ParamCurve = Extract<CurveSegment2, { kind: 'curve' }>;
const curveT = (s: ParamCurve, u: number) => s.t0 + (s.t1 - s.t0) * u;
export const segStart = (s: CurveSegment2): XY => s.kind === 'line' ? s.a : s.kind === 'curve' ? s.f(s.t0) : [s.c[0] + s.r * Math.cos(s.t0), s.c[1] + s.r * Math.sin(s.t0)];
export const segEnd = (s: CurveSegment2): XY => s.kind === 'line' ? s.b : s.kind === 'curve' ? s.f(s.t1) : [s.c[0] + s.r * Math.cos(s.t0 + s.sweep), s.c[1] + s.r * Math.sin(s.t0 + s.sweep)];
export const segAt = (s: CurveSegment2, u: number): XY => s.kind === 'line' ? [s.a[0] + (s.b[0] - s.a[0]) * u, s.a[1] + (s.b[1] - s.a[1]) * u]
  : s.kind === 'curve' ? s.f(curveT(s, u)) : [s.c[0] + s.r * Math.cos(s.t0 + s.sweep * u), s.c[1] + s.r * Math.sin(s.t0 + s.sweep * u)];
export function segAtInto(s: CurveSegment2, u: number, out: [number, number]): void {
  if (s.kind === 'line') { out[0] = s.a[0] + (s.b[0] - s.a[0]) * u; out[1] = s.a[1] + (s.b[1] - s.a[1]) * u; return; }
  if (s.kind === 'curve') {
    const t = s.t0 + (s.t1 - s.t0) * u;
    if (s.f.into) { s.f.into(t, out); return; }
    const q = s.f(t); out[0] = q[0]; out[1] = q[1]; return;
  }
  const a = s.t0 + s.sweep * u;
  out[0] = s.c[0] + s.r * Math.cos(a); out[1] = s.c[1] + s.r * Math.sin(a);
}
export const _isP: [number, number] = [0, 0], _isPu: [number, number] = [0, 0];
export const _isQ: [number, number] = [0, 0], _isQv: [number, number] = [0, 0];
/** The same piece traversed the other way. */
export const segReverse = (s: CurveSegment2): CurveSegment2 => s.kind === 'line' ? { ...s, a: s.b, b: s.a } : s.kind === 'curve' ? { ...s, t0: s.t1, t1: s.t0 } : { ...s, t0: s.t0 + s.sweep, sweep: -s.sweep };
/** The sub-piece between parameters u0 < u1. */
export function segPart(s: CurveSegment2, u0: number, u1: number, a: XY, b: XY): CurveSegment2 {
  return s.kind === 'line' ? { ...s, a, b } : s.kind === 'curve' ? { ...s, t0: curveT(s, u0), t1: curveT(s, u1) } : { ...s, t0: s.t0 + s.sweep * u0, sweep: s.sweep * (u1 - u0) };
}
// Gauss–Legendre on [0, 1] (8 points).
export const GL8 = (() => {
  const x = [0.1834346424956498, 0.5255324099163290, 0.7966664774136267, 0.9602898564975363], w = [0.3626837833783620, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763];
  return [...x.map((v, i) => [(1 - v) / 2, w[i] / 2]), ...x.map((v, i) => [(1 + v) / 2, w[i] / 2])] as [number, number][];
})();
// Gauss–Kronrod G7–K15 abscissae and weights on [-1, 1] (symmetric about 0).
const GK_X = [0, 0.20778495500789848, 0.4058451513773972, 0.5860872354676911, 0.7415311855993945, 0.8648644233597691, 0.9491079123427585, 0.9914553711208126];
const GK_WK = [0.20948214108472782, 0.20443294007529889, 0.19035057806478542, 0.1690047266392679, 0.14065325971552592, 0.10479001032225017, 0.06309209262997854, 0.02293532201052922];
const GK_WG = [0.4179591836734694, 0, 0.3818300505051189, 0, 0.27970539148927664, 0, 0.1294849661688697, 0];
const _intP: [number, number] = [0, 0], _intA: [number, number] = [0, 0], _intB: [number, number] = [0, 0], _intD: [number, number] = [0, 0];
/** ∫ g(point, derivative) du over [0, 1] of a segment (adaptive Gauss–Kronrod G7–K15, zero-alloc evaluation via segAtInto). */
export function segIntegral(s: CurveSegment2, g: (p: XY, d: XY) => number): number { return integrate(s, g); }
function integrate(s: CurveSegment2, g: (p: XY, d: XY) => number): number {
  const isNurbs = s.kind === 'curve' && s.nurbs !== undefined;
  const nurbs = isNurbs ? s.nurbs! : null;
  const t0 = isNurbs ? s.t0 : 0;
  const dt = isNurbs ? s.t1 - s.t0 : 0;
  const evalAt = (u: number, h: number): number => {
    if (nurbs) {
      const { point, derivative } = evaluateNurbs2D1(nurbs, t0 + dt * u);
      _intD[0] = derivative[0] * dt; _intD[1] = derivative[1] * dt;
      return g(point, _intD);
    }
    const ua = u > h ? u - h : 0, ub = u + h < 1 ? u + h : 1, invDu = 1 / (ub - ua);
    segAtInto(s, u, _intP); segAtInto(s, ua, _intA); segAtInto(s, ub, _intB);
    _intD[0] = (_intB[0] - _intA[0]) * invDu; _intD[1] = (_intB[1] - _intA[1]) * invDu;
    return g(_intP, _intD);
  };
  // Optimal central-difference step in float64 is ~eps^(1/3) (~6e-6). Keeping h fixed at 1e-5
  // avoids catastrophic cancellation (shrinking h with `half * 1e-3` drove h -> 1e-8 on
  // large-coordinate curves, injecting float64 roundoff noise that stalled adapt() at MAX_DEPTH; #5159).
  const FD_STEP = 1e-5;
  const MAX_DEPTH = 10;
  const adapt = (a: number, b: number, depth: number): number => {
    const mid = 0.5 * (a + b), half = 0.5 * (b - a);
    const f0 = evalAt(mid, FD_STEP);
    let sumK = GK_WK[0] * f0;
    let sumG = GK_WG[0] * f0;
    for (let i = 1; i < 8; i++) {
      const dx = half * GK_X[i];
      const fSum = evalAt(mid - dx, FD_STEP) + evalAt(mid + dx, FD_STEP);
      sumK += GK_WK[i] * fSum;
      const wg = GK_WG[i];
      if (wg !== 0) sumG += wg * fSum;
    }
    const ik = sumK * half, ig = sumG * half;
    if (depth >= MAX_DEPTH || Math.abs(ik - ig) <= 1e-9 * Math.max(1, Math.abs(ik))) return ik;
    return adapt(a, mid, depth + 1) + adapt(mid, b, depth + 1);
  };
  let acc = 0;
  const pieces = 8;
  for (let k = 0; k < pieces; k++) acc += adapt(k / pieces, (k + 1) / pieces, 0);
  return acc;
}

/** 2D convex hull (CCW, Andrew's monotone chain) for NURBS control-polygon pruning (#1543). */
function convexHull2D(pts: readonly (readonly [number, number])[]): XY[] {
  const n = pts.length;
  if (n <= 1) return pts.map(p => [p[0], p[1]]);
  const sorted: XY[] = pts.map(p => [p[0], p[1]]);
  sorted.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross2 = (o: XY, a: XY, b: XY) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: XY[] = [];
  for (let i = 0; i < n; i++) {
    const p = sorted[i];
    if (lower.length && lower[lower.length - 1][0] === p[0] && lower[lower.length - 1][1] === p[1]) continue;
    while (lower.length >= 2 && cross2(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: XY[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const p = sorted[i];
    if (upper.length && upper[upper.length - 1][0] === p[0] && upper[upper.length - 1][1] === p[1]) continue;
    while (upper.length >= 2 && cross2(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  if (lower.length === 1) return lower;
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

const nurbsHullCache = new WeakMap<ParamCurve, { hull: XY[]; lo: XY; hi: XY }>();
export function nurbsHullOf(s: ParamCurve): { hull: XY[]; lo: XY; hi: XY } {
  let cached = nurbsHullCache.get(s);
  if (cached) return cached;
  const nurbs = s.nurbs!;
  let ctrl: (readonly [number, number])[] = nurbs.controlPoints as (readonly [number, number])[];
  try {
    const [dom0, dom1] = nurbs2Domain(nurbs);
    const u0 = Math.min(s.t0, s.t1), u1 = Math.max(s.t0, s.t1);
    const tol = 1e-12 * Math.max(1, Math.abs(dom0), Math.abs(dom1));
    if (u0 > dom0 + tol || u1 < dom1 - tol) {
      const sub = restrictNurbs2Interval(nurbs, u0, u1, 64);
      const pts: [number, number][] = [];
      for (let i = 0; i < sub.length; i++) {
        for (const p of sub[i].controlPoints) pts.push(p);
      }
      if (pts.length >= 2) ctrl = pts;
    }
  } catch {
    // Fall back conservatively to full curve control polygon.
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < ctrl.length; i++) {
    const x = ctrl[i][0], y = ctrl[i][1];
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  const hull = convexHull2D(ctrl);
  cached = { hull, lo: [x0, y0], hi: [x1, y1] };
  nurbsHullCache.set(s, cached);
  return cached;
}

/** True iff point `p` lies strictly outside CCW convex polygon `hull` by more than `eps`. */
function pointOutsideHull(px: number, py: number, hull: readonly XY[], eps: number): boolean {
  const m = hull.length;
  if (m < 3) return false;
  for (let i = 0; i < m; i++) {
    const a = hull[i], b = hull[(i + 1) % m];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const el = Math.hypot(ex, ey);
    if (!(el > 0)) continue;
    // Outward normal for CCW polygon is (ey, -ex) / el.
    const dist = ((px - a[0]) * ey - (py - a[1]) * ex) / el;
    if (dist > eps) return true;
  }
  return false;
}

/** Separating Axis Theorem test: true iff convex polygons `A` and `B` are separated by strictly more than `eps`. */
export function hullsSeparated(A: readonly XY[], B: readonly XY[], eps: number): boolean {
  if (!A.length || !B.length) return false;
  const checkAxes = (poly: readonly XY[]): boolean => {
    const m = poly.length;
    const edgeCount = m === 2 ? 1 : m;
    for (let i = 0; i < edgeCount; i++) {
      const a = poly[i], b = poly[(i + 1) % m];
      const ex = b[0] - a[0], ey = b[1] - a[1];
      const el = Math.hypot(ex, ey);
      if (!(el > 0)) continue;
      const nx = ey / el, ny = -ex / el;
      let aMin = Infinity, aMax = -Infinity;
      for (let k = 0; k < A.length; k++) {
        const v = A[k][0] * nx + A[k][1] * ny;
        if (v < aMin) aMin = v; if (v > aMax) aMax = v;
      }
      let bMin = Infinity, bMax = -Infinity;
      for (let k = 0; k < B.length; k++) {
        const v = B[k][0] * nx + B[k][1] * ny;
        if (v < bMin) bMin = v; if (v > bMax) bMax = v;
      }
      if (bMin - aMax > eps || aMin - bMax > eps) return true;
    }
    return false;
  };
  return checkAxes(A) || checkAxes(B);
}

export function segmentConvexHull(s: CurveSegment2): readonly XY[] {
  if (s.kind === 'line') return [s.a, s.b];
  if (s.kind === 'arc') {
    const cx = s.c[0], cy = s.c[1], r = Math.abs(s.r);
    return [[cx - r, cy - r], [cx + r, cy - r], [cx + r, cy + r], [cx - r, cy + r]];
  }
  if (s.nurbs) return nurbsHullOf(s).hull;
  const { lo, hi } = samples(s);
  return [[lo[0], lo[1]], [hi[0], lo[1]], [hi[0], hi[1]], [lo[0], hi[1]]];
}
/** Points along a parametric curve's polyline (n pieces, both ends included). */
export const areas = new WeakMap<CurveSegment2, number>();
export const polyline = (s: CurveSegment2, n: number) => s.kind === 'curve' && n === CURVE_SAMPLES ? samplesOf(s) : Array.from({ length: n + 1 }, (_, k) => segAt(s, k / n));
/** A general curve's CURVE_SAMPLES + 1 samples and their box padded by the longest chord, once per segment. */
export const sampled = new WeakMap<CurveSegment2, { ps: XY[]; lo: XY; hi: XY }>();
export function samples(s: CurveSegment2) {
  let r = sampled.get(s);
  if (!r) {
    const ps = Array.from({ length: CURVE_SAMPLES + 1 }, (_, k) => segAt(s, k / CURVE_SAMPLES)), lo: XY = [Infinity, Infinity], hi: XY = [-Infinity, -Infinity];
    let pad = 0;
    for (let k = 0; k <= CURVE_SAMPLES; k++) {
      for (const a of [0, 1]) { lo[a] = Math.min(lo[a], ps[k][a]); hi[a] = Math.max(hi[a], ps[k][a]); }
      if (k) pad = Math.max(pad, Math.hypot(ps[k][0] - ps[k - 1][0], ps[k][1] - ps[k - 1][1]));
    }
    r = { ps, lo: [lo[0] - pad, lo[1] - pad], hi: [hi[0] + pad, hi[1] + pad] }; sampled.set(s, r);
  }
  return r;
}
const samplesOf = (s: CurveSegment2) => samples(s).ps;
/** A general curve's 2 CURVE_SAMPLES + 1 samples and y-range (crossings with horizontal lines), once per segment. */
const denseSampled = new WeakMap<CurveSegment2, { ps: XY[]; minY: number; maxY: number }>();
export function denseSamples(s: CurveSegment2): { ps: XY[]; minY: number; maxY: number } {
  let r = denseSampled.get(s);
  if (!r) {
    const n = CURVE_SAMPLES * 2, ps = new Array<XY>(n + 1);
    let minY = Infinity, maxY = -Infinity;
    for (let k = 0; k <= n; k++) {
      const q = segAt(s, k / n);
      ps[k] = q;
      if (q[1] < minY) minY = q[1];
      if (q[1] > maxY) maxY = q[1];
    }
    r = { ps, minY, maxY };
    denseSampled.set(s, r);
  }
  return r;
}
/**
 * A ring's box [x0, y0, x1, y1] as `locateInRegion` sees it: a line's ends, an arc's whole circle, a general curve's
 * samples padded by their longest chord (`surelyOff`'s box). A point farther than the tolerance outside it is on none of
 * its segments, and a horizontal line through it crosses the ring an even number of times beyond it (none, or all of them
 * on a closed ring). Made once a ring.
 */
const ringBoxes = new WeakMap<readonly CurveSegment2[], readonly [number, number, number, number]>();
export function ringBox(ring: readonly CurveSegment2[]): readonly [number, number, number, number] {
  let b = ringBoxes.get(ring);
  if (!b) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const g of ring) {
      let lo: readonly number[], hi: readonly number[];
      if (g.kind === 'line') { lo = [Math.min(g.a[0], g.b[0]), Math.min(g.a[1], g.b[1])]; hi = [Math.max(g.a[0], g.b[0]), Math.max(g.a[1], g.b[1])]; }
      else if (g.kind === 'arc') { lo = [g.c[0] - g.r, g.c[1] - g.r]; hi = [g.c[0] + g.r, g.c[1] + g.r]; }
      else { const r = samples(g); lo = r.lo; hi = r.hi; }
      if (lo[0] < x0) x0 = lo[0]; if (lo[1] < y0) y0 = lo[1]; if (hi[0] > x1) x1 = hi[0]; if (hi[1] > y1) y1 = hi[1];
    }
    b = [x0, y0, x1, y1]; ringBoxes.set(ring, b);
  }
  return b;
}
/** Whether p lies outside a box [x0, y0, x1, y1] by more than `pad` (NaN coordinates: not outside). */
export const outsideBy = (b: readonly number[], p: XY, pad: number) => p[0] < b[0] - pad || p[0] > b[2] + pad || p[1] < b[1] - pad || p[1] > b[3] + pad;
/** A region's box: its rings' (as `ringBox`). Outside it by more than the tolerance, a point is 'out' for `locateInRegion`. */
const regionBoxes = new WeakMap<CurveRegion2, readonly [number, number, number, number]>();
export function regionBox(region: CurveRegion2): readonly [number, number, number, number] {
  let b = regionBoxes.get(region);
  if (!b) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const ring of [region.outer, ...region.holes]) { const r = ringBox(ring); if (r[0] < x0) x0 = r[0]; if (r[1] < y0) y0 = r[1]; if (r[2] > x1) x1 = r[2]; if (r[3] > y1) y1 = r[3]; }
    b = [x0, y0, x1, y1]; regionBoxes.set(region, b);
  }
  return b;
}
/** Whether p is surely farther than eps from a general curve (outside its padded sample box or NURBS convex hull). */
export const surelyOff = (s: CurveSegment2, p: XY, eps: number) => {
  if (s.kind !== 'curve') return false;
  if (s.nurbs) {
    const { hull, lo, hi } = nurbsHullOf(s);
    if (p[0] < lo[0] - eps || p[1] < lo[1] - eps || p[0] > hi[0] + eps || p[1] > hi[1] + eps) return true;
    return pointOutsideHull(p[0], p[1], hull, eps);
  }
  const { lo, hi } = samples(s);
  return p[0] < lo[0] - eps || p[1] < lo[1] - eps || p[0] > hi[0] + eps || p[1] > hi[1] + eps;
};
export const CURVE_SAMPLES = 64;
/** Where liesAlong looks first: the middle, then the ends. */
const LIES_ALONG_FIRST: readonly number[] = [0.5, 0, 1];
/** The parameters crossingsAt reads a general curve at (those of its dense samples). */
export const DENSE_US: readonly number[] = Array.from({ length: CURVE_SAMPLES * 2 + 1 }, (_, k) => k / (CURVE_SAMPLES * 2));
// 3-point Gauss–Legendre on [0, 1] (exact for polynomials up to degree 5: cubic Green's integrand ½(x y' − y x')).
const GL3_X = [0.11270166537925831, 0.5, 0.8872983346207417];
const GL3_W = [0.2777777777777778, 0.4444444444444444, 0.2777777777777778];
/** Exact knot-span Green's area ½∫(x y' − y x') dt for a 2D NURBS segment (zero adaptive thrashing across internal knots). */
function nurbsSegArea(s: ParamCurve): number | undefined {
  const nurbs = s.nurbs!;
  if (s.t0 === s.t1) return 0;
  const [dom0, dom1] = nurbs2Domain(nurbs);
  const sign = s.t1 > s.t0 ? 1 : -1;
  const lo = Math.min(s.t0, s.t1), hi = Math.max(s.t0, s.t1);
  if (lo < dom0 - 1e-12 || hi > dom1 + 1e-12) return undefined;
  const polyCubic = nurbs.degree <= 3 && (!nurbs.weights || nurbs.weights.every(w => w === 1));
  const K = nurbs.knots;
  const breaks: number[] = [lo];
  for (let i = 0; i < K.length; i++) {
    const k = K[i];
    if (k > lo + 1e-14 && k < hi - 1e-14 && k > breaks[breaks.length - 1] + 1e-14) breaks.push(k);
  }
  breaks.push(hi);
  let sum = 0;
  if (polyCubic) {
    for (let bi = 0; bi + 1 < breaks.length; bi++) {
      const a = breaks[bi], b = breaks[bi + 1], dt = b - a;
      if (!(dt > 0)) continue;
      for (let gi = 0; gi < 3; gi++) {
        const { point, derivative } = evaluateNurbs2D1(nurbs, a + dt * GL3_X[gi]);
        sum += 0.5 * (point[0] * derivative[1] - point[1] * derivative[0]) * dt * GL3_W[gi];
      }
    }
    return sign * sum;
  }
  const panelGL8 = (a: number, b: number): number => {
    const dt = b - a;
    if (!(dt > 0)) return 0;
    let acc = 0;
    for (let gi = 0; gi < GL8.length; gi++) {
      const [u, w] = GL8[gi];
      const { point, derivative } = evaluateNurbs2D1(nurbs, a + dt * u);
      acc += 0.5 * (point[0] * derivative[1] - point[1] * derivative[0]) * dt * w;
    }
    return acc;
  };
  const adaptPanel = (a: number, b: number, whole: number, depth: number): number => {
    if (!Number.isFinite(whole)) return NaN;
    const mid = 0.5 * (a + b);
    const left = panelGL8(a, mid), right = panelGL8(mid, b);
    const combined = left + right;
    if (Math.abs(combined - whole) <= 1e-11 * (1 + Math.abs(combined))) return combined;
    if (depth >= 8) return NaN;
    const lRes = adaptPanel(a, mid, left, depth + 1);
    if (!Number.isFinite(lRes)) return NaN;
    const rRes = adaptPanel(mid, b, right, depth + 1);
    return Number.isFinite(rRes) ? lRes + rRes : NaN;
  };
  for (let bi = 0; bi + 1 < breaks.length; bi++) {
    const a = breaks[bi], b = breaks[bi + 1];
    if (!(b > a)) continue;
    const spanVal = adaptPanel(a, b, panelGL8(a, b), 0);
    if (!Number.isFinite(spanVal)) return undefined;
    sum += spanVal;
  }
  return sign * sum;
}
/** Area contribution ½∮(x dy − y dx) of a segment. */
export function segArea(s: CurveSegment2): number {
  if (s.kind === 'line') return (s.a[0] * s.b[1] - s.b[0] * s.a[1]) / 2;
  if (s.kind === 'curve') {
    let a = areas.get(s);
    if (a === undefined) {
      if (s.f.area) {
        const fast = s.f.area(s.t0, s.t1);
        if (fast !== undefined && Number.isFinite(fast)) { areas.set(s, fast); return fast; }
      }
      if (s.nurbs) {
        const fastNurbs = nurbsSegArea(s);
        if (fastNurbs !== undefined && Number.isFinite(fastNurbs)) { areas.set(s, fastNurbs); return fastNurbs; }
      }
      a = integrate(s, (p, d) => (p[0] * d[1] - p[1] * d[0]) / 2);
      areas.set(s, a);
    }
    return a;
  }
  const t1 = s.t0 + s.sweep;
  return (s.r * s.r * s.sweep + s.c[0] * s.r * (Math.sin(t1) - Math.sin(s.t0)) - s.c[1] * s.r * (Math.cos(t1) - Math.cos(s.t0))) / 2;
}
const ringAreas = new WeakMap<readonly CurveSegment2[], { len: number; first: CurveSegment2 | undefined; last: CurveSegment2 | undefined; area: number }>();
export function ringArea(ring: readonly CurveSegment2[]): number {
  const n = ring.length;
  if (n === 0) return 0;
  const first = ring[0], last = ring[n - 1];
  const hit = ringAreas.get(ring);
  if (hit && hit.len === n && hit.first === first && hit.last === last) return hit.area;
  let area = 0;
  for (let i = 0; i < n; i++) area += segArea(ring[i]);
  ringAreas.set(ring, { len: n, first, last, area });
  return area;
}
export function regionArea(r: CurveRegion2): number {
  let area = ringArea(r.outer);
  const holes = r.holes;
  for (let i = 0; i < holes.length; i++) area += ringArea(holes[i]);
  return area;
}
/** Points along a ring (arcs every ≤ 5°), end points excluded. */
export function sampleRing(ring: readonly CurveSegment2[], step = Math.PI / 36): XY[] {
  const out: XY[] = [];
  for (let i = 0; i < ring.length; i++) {
    const s = ring[i];
    if (s.kind === 'line') {
      out.push(s.a);
    } else if (s.kind === 'curve') {
      const cached = sampled.get(s);
      if (cached) {
        const ps = cached.ps;
        for (let k = 0; k < CURVE_SAMPLES; k++) out.push(ps[k]);
      } else {
        for (let k = 0; k < CURVE_SAMPLES; k++) out.push(segAt(s, k / CURVE_SAMPLES));
      }
    } else {
      const n = Math.max(2, Math.ceil(Math.abs(s.sweep) / step));
      const cx = s.c[0], cy = s.c[1], r = s.r, t0 = s.t0, sweep = s.sweep;
      for (let k = 0; k < n; k++) {
        const t = t0 + sweep * (k / n);
        out.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
      }
    }
  }
  return out;
}
/** 2D bounding box [minX, minY, maxX, maxY] of a sampled polygon. */
export function polyBox(poly: readonly XY[]): readonly [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const q = poly[i], x = q[0], y = q[1];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}
/** Whether p is guaranteed outside a closed polygon's bounding box for `pointInPolygon`. */
export function pointOutsidePolyBox(p: XY, b: readonly [number, number, number, number]): boolean {
  const px = p[0], py = p[1];
  return py < b[1] || py >= b[3] || px < b[0] - 1e-12 * (1 + Math.abs(b[0])) || px > b[2] + 1e-12 * (1 + Math.abs(b[2]));
}
/** Even–odd point in a polygon (sampled rings). */
export const pointInPolygon = (p: XY, poly: readonly XY[]): boolean => {
  const n = poly.length;
  if (n === 0) return false;
  const px = p[0], py = p[1];
  let c = false;
  let bx = poly[n - 1][0], by = poly[n - 1][1];
  for (let i = 0; i < n; i++) {
    const a = poly[i], ax = a[0], ay = a[1];
    if ((ay > py) !== (by > py)) {
      if (ax > px && bx > px) c = !c;
      else if ((ax > px || bx > px) && px < (bx - ax) * (py - ay) / (by - ay) + ax) c = !c;
    }
    bx = ax; by = ay;
  }
  return c;
};

/** Whether every one of a's CURVE_SAMPLES + 1 samples lies within eps of b (its middle and ends looked at first). */
export function liesAlong(a: CurveSegment2, b: CurveSegment2, eps: number): boolean {
  for (const u of LIES_ALONG_FIRST) { const p = segAt(a, u); if (!pointWithinSeg(b, p, eps)) return false; }
  const ps = a.kind === 'curve' ? samplesOf(a) : polyline(a, CURVE_SAMPLES);
  for (let i = 0; i < ps.length; i++) if (!pointWithinSeg(b, ps[i], eps)) return false;
  return true;
}
let _gnDx = 0, _gnDy = 0, _gnD2 = 0;
const _gnQ1: [number, number] = [0, 0];
const _gnQ2: [number, number] = [0, 0];
/**
 * Exact 60-step golden-section search for the u in [lo, hi] nearest p, using scalar distance math
 * and recording the converged delta (_gnDx, _gnDy, _gnD2) so paramOf/segDistance avoid redundant evals.
 * When `earlyStopD2 > 0` is given (for boolean distance checks), returns early as soon as any
 * evaluated point on the curve satisfies squared distance <= earlyStopD2.
 */
function goldenNearest(s: CurveSegment2, px: number, py: number, lo: number, hi: number, earlyStopD2 = -1): number {
  const isCurve = s.kind === 'curve';
  const t0 = isCurve ? s.t0 : 0, dt = isCurve ? s.t1 - s.t0 : 0;
  const fInto = isCurve ? s.f.into : undefined;
  if (fInto) {
    for (let i = 0; i < 60; i++) {
      const span = hi - lo;
      const m1 = hi - span * 0.6180339887, m2 = lo + span * 0.6180339887;
      fInto(t0 + dt * m1, _gnQ1);
      const dx1 = _gnQ1[0] - px, dy1 = _gnQ1[1] - py;
      const d1 = dx1 * dx1 + dy1 * dy1;
      if (d1 <= earlyStopD2) { _gnDx = dx1; _gnDy = dy1; _gnD2 = d1; return m1; }
      fInto(t0 + dt * m2, _gnQ2);
      const dx2 = _gnQ2[0] - px, dy2 = _gnQ2[1] - py;
      const d2 = dx2 * dx2 + dy2 * dy2;
      if (d2 <= earlyStopD2) { _gnDx = dx2; _gnDy = dy2; _gnD2 = d2; return m2; }
      if (d1 < d2) hi = m2; else lo = m1;
    }
    const mid = (lo + hi) / 2;
    fInto(t0 + dt * mid, _gnQ1);
    _gnDx = _gnQ1[0] - px; _gnDy = _gnQ1[1] - py; _gnD2 = _gnDx * _gnDx + _gnDy * _gnDy;
    return mid;
  }
  for (let i = 0; i < 60; i++) {
    const span = hi - lo;
    const m1 = hi - span * 0.6180339887, m2 = lo + span * 0.6180339887;
    const q1 = isCurve ? s.f(t0 + dt * m1) : segAt(s, m1);
    const dx1 = q1[0] - px, dy1 = q1[1] - py, d1 = dx1 * dx1 + dy1 * dy1;
    if (d1 <= earlyStopD2) { _gnDx = dx1; _gnDy = dy1; _gnD2 = d1; return m1; }
    const q2 = isCurve ? s.f(t0 + dt * m2) : segAt(s, m2);
    const dx2 = q2[0] - px, dy2 = q2[1] - py, d2 = dx2 * dx2 + dy2 * dy2;
    if (d2 <= earlyStopD2) { _gnDx = dx2; _gnDy = dy2; _gnD2 = d2; return m2; }
    if (d1 < d2) hi = m2; else lo = m1;
  }
  const mid = (lo + hi) / 2;
  const q = isCurve ? s.f(t0 + dt * mid) : segAt(s, mid);
  _gnDx = q[0] - px; _gnDy = q[1] - py; _gnD2 = _gnDx * _gnDx + _gnDy * _gnDy;
  return mid;
}
/** Parameter u ∈ [0, 1] of a point known to lie on the segment's carrier (line or circle). */
export function paramOf(s: CurveSegment2, p: XY): number {
  if (s.kind === 'curve') {
    // Nearest polyline sample, then golden-section search on the squared distance around it.
    const ps = samplesOf(s);
    const px = p[0], py = p[1];
    let best = 0, bd = Infinity;
    for (let k = 0; k <= CURVE_SAMPLES; k++) {
      const q = ps[k], dx = q[0] - px, dy = q[1] - py, v = dx * dx + dy * dy;
      if (v < bd) { bd = v; best = k; }
    }
    const lo = Math.max(0, (best - 1) / CURVE_SAMPLES), hi = Math.min(1, (best + 1) / CURVE_SAMPLES);
    // (A point on a curve sampled sparsely against its turn — a plane's ellipse on a cylinder nearly along its axis, 25 mm
    // a sample — can lie nearer a sample of another of its branches, and the search beside that sample ends far off: a
    // crossing found exactly was taken for 6.7 mm off the curve. Then the spans of the chords nearer p than that are
    // searched, nearest first, and the first point where p lies on the curve (within 1e-6 of its size) is kept. A point
    // off the curve keeps the search beside its nearest sample, and so does a point by a closed curve's ends: there the
    // chord across from its nearest end is not searched — the arrangement takes such a point at the end it is nearest.
    // L4 fuzz 73, D197.)
    const u0 = goldenNearest(s, px, py, lo, hi), d0 = _gnD2, dx0 = _gnDx, dy0 = _gnDy;
    const on = 1e-6 * (1 + Math.abs(px) + Math.abs(py)), on2 = on * on, N = CURVE_SAMPLES;
    if (d0 > on2) {
      const closed = Math.hypot(ps[0][0] - ps[N][0], ps[0][1] - ps[N][1]) <= on;
      for (const k of nearerChords(ps, px, py, d0)) {
        if (closed && ((best === N && k === 0) || (best === 0 && k === N - 1))) continue;
        const u = goldenNearest(s, px, py, Math.max(0, (k - 0.5) / CURVE_SAMPLES), Math.min(1, (k + 1.5) / CURVE_SAMPLES));
        if (_gnD2 <= on2) return u;
      }
      _gnDx = dx0; _gnDy = dy0; _gnD2 = d0;
    }
    return u0;
  }
  if (s.kind === 'line') {
    const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1];
    return ((p[0] - s.a[0]) * dx + (p[1] - s.a[1]) * dy) / (dx * dx + dy * dy);
  }
  // Angle from the start along the sweep direction in [0, 2π); past the end it is the nearer of the
  // two readings (slightly before the start or slightly after the end).
  const dir = Math.sign(s.sweep), w = Math.abs(s.sweep);
  let dt = (Math.atan2(p[1] - s.c[1], p[0] - s.c[0]) - s.t0) * dir;
  dt = ((dt % TWO_PI) + TWO_PI) % TWO_PI;
  if (dt > w && TWO_PI - dt < dt - w) dt -= TWO_PI;
  return dt / w;
}
/** The chords k (samples k to k + 1) of a polyline whose squared distance from (px, py) is below d2, nearest first. */
function nearerChords(ps: readonly XY[], px: number, py: number, d2: number): number[] {
  const out: { k: number; d: number }[] = [];
  for (let k = 0; k + 1 < ps.length; k++) {
    const a = ps[k], b = ps[k + 1], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? clamp(((px - a[0]) * dx + (py - a[1]) * dy) / l2, 0, 1) : 0, ex = a[0] + t * dx - px, ey = a[1] + t * dy - py, d = ex * ex + ey * ey;
    if (d < d2) out.push({ k, d });
  }
  return out.sort((x, y) => x.d - y.d).map(x => x.k);
}
/** Exact IEEE-754 equivalent of `Math.hypot(dx, dy) <= eps`, avoiding libm hypot outside the 1e-10 boundary band. */
export function hypotWithin(dx: number, dy: number, eps: number): boolean {
  if (dx === 0 && dy === 0) return eps >= 0;
  const ax = dx < 0 ? -dx : dx, ay = dy < 0 ? -dy : dy;
  if (ax > eps || ay > eps) return false;
  if (eps > 1e-100 && eps < 1e100) {
    const d2 = dx * dx + dy * dy, eps2 = eps * eps;
    if (d2 < eps2 * 0.9999999999) return true;
    if (d2 > eps2 * 1.0000000001) return false;
  }
  return Math.hypot(dx, dy) <= eps;
}
/** Exact equivalent of `!surelyOff(s, [px, py], eps) && segDistance(s, [px, py]) <= eps` with conservative AABB/annulus culling. */
export function pointWithinSegXY(s: CurveSegment2, px: number, py: number, eps: number): boolean {
  if (s.kind === 'line') {
    const ax = s.a[0], ay = s.a[1], bx = s.b[0], by = s.b[1];
    const pad = eps * (1 + 1e-9) + 1e-12 * (Math.abs(ax) + Math.abs(bx) + Math.abs(ay) + Math.abs(by));
    if ((ax > px + pad && bx > px + pad) || (ax < px - pad && bx < px - pad)) return false;
    if ((ay > py + pad && by > py + pad) || (ay < py - pad && by < py - pad)) return false;
    const dx = bx - ax, dy = by - ay;
    const u = clamp(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy), 0, 1);
    return hypotWithin(ax + dx * u - px, ay + dy * u - py, eps);
  }
  if (s.kind === 'arc') {
    const cx = s.c[0], cy = s.c[1], r = s.r;
    const dx = px - cx, dy = py - cy;
    if (r >= 0) {
      const pad = eps * (1 + 1e-9) + 1e-12 * (Math.abs(px) + Math.abs(py) + r);
      const outer = r + pad, d2 = dx * dx + dy * dy;
      if (d2 > outer * outer) return false;
      if (r > pad) { const inner = r - pad; if (d2 < inner * inner) return false; }
    }
    const dir = Math.sign(s.sweep), w = Math.abs(s.sweep);
    let dt = (Math.atan2(dy, dx) - s.t0) * dir;
    dt = ((dt % TWO_PI) + TWO_PI) % TWO_PI;
    if (dt > w && TWO_PI - dt < dt - w) dt -= TWO_PI;
    const u = clamp(dt / w, 0, 1);
    const t = s.t0 + s.sweep * u;
    return hypotWithin(cx + r * Math.cos(t) - px, cy + r * Math.sin(t) - py, eps);
  }
  if (s.nurbs) {
    const { hull, lo, hi } = nurbsHullOf(s);
    if (px < lo[0] - eps || py < lo[1] - eps || px > hi[0] + eps || py > hi[1] + eps) return false;
    if (pointOutsideHull(px, py, hull, eps)) return false;
  } else {
    const { lo, hi } = samples(s);
    if (px < lo[0] - eps || py < lo[1] - eps || px > hi[0] + eps || py > hi[1] + eps) return false;
  }
  const ps = samplesOf(s);
  let best = 0, bd = Infinity;
  for (let k = 0; k <= CURVE_SAMPLES; k++) {
    const q = ps[k], dx = q[0] - px, dy = q[1] - py, v = dx * dx + dy * dy;
    if (v < bd) { bd = v; best = k; }
  }
  if (hypotWithin(ps[best][0] - px, ps[best][1] - py, eps)) return true;
  // Probe linear projection onto the two chords adjacent to `best` — for smooth curves this hits within eps in 1 eval.
  const t0 = s.t0, dt = s.t1 - t0, fInto = s.f.into;
  for (let side = -1; side <= 1; side += 2) {
    const nb = best + side;
    if (nb < 0 || nb > CURVE_SAMPLES) continue;
    const a = ps[best], b = ps[nb], cdx = b[0] - a[0], cdy = b[1] - a[1], l2 = cdx * cdx + cdy * cdy;
    if (!(l2 > 0)) continue;
    const frac = ((px - a[0]) * cdx + (py - a[1]) * cdy) / l2;
    if (frac > 0 && frac < 1) {
      const uProj = (best + side * frac) / CURVE_SAMPLES;
      if (fInto) {
        fInto(t0 + dt * uProj, _gnQ1);
        if (hypotWithin(_gnQ1[0] - px, _gnQ1[1] - py, eps)) return true;
      } else {
        const qp = s.f(t0 + dt * uProj);
        if (hypotWithin(qp[0] - px, qp[1] - py, eps)) return true;
      }
    }
  }
  const earlyD2 = eps > 1e-100 && eps < 1e100 ? eps * eps * 0.9999999999 : -1;
  goldenNearest(s, px, py, Math.max(0, (best - 1) / CURVE_SAMPLES), Math.min(1, (best + 1) / CURVE_SAMPLES), earlyD2);
  if (hypotWithin(_gnDx, _gnDy, eps)) return true;
  const d0 = _gnD2;
  const on = 1e-6 * (1 + Math.abs(px) + Math.abs(py)), on2 = on * on, N = CURVE_SAMPLES;
  if (d0 > on2) {
    const closed = Math.hypot(ps[0][0] - ps[N][0], ps[0][1] - ps[N][1]) <= on;
    for (const k of nearerChords(ps, px, py, d0)) {
      if (closed && ((best === N && k === 0) || (best === 0 && k === N - 1))) continue;
      goldenNearest(s, px, py, Math.max(0, (k - 0.5) / CURVE_SAMPLES), Math.min(1, (k + 1.5) / CURVE_SAMPLES), Math.min(earlyD2, on2 * 0.9999999999));
      if (_gnD2 <= on2) return hypotWithin(_gnDx, _gnDy, eps);
    }
  }
  return false;
}
export function pointWithinSeg(s: CurveSegment2, p: XY, eps: number): boolean {
  return pointWithinSegXY(s, p[0], p[1], eps);
}
/** Distance from p to the segment (scalar fast paths avoid temporary [x, y] allocations). */
export function segDistance(s: CurveSegment2, p: XY): number {
  if (s.kind === 'line') {
    const ax = s.a[0], ay = s.a[1], dx = s.b[0] - ax, dy = s.b[1] - ay;
    const u = clamp(((p[0] - ax) * dx + (p[1] - ay) * dy) / (dx * dx + dy * dy), 0, 1);
    return Math.hypot(ax + dx * u - p[0], ay + dy * u - p[1]);
  }
  if (s.kind === 'arc') {
    const u = clamp(paramOf(s, p), 0, 1);
    const t = s.t0 + s.sweep * u;
    return Math.hypot(s.c[0] + s.r * Math.cos(t) - p[0], s.c[1] + s.r * Math.sin(t) - p[1]);
  }
  paramOf(s, p);
  return Math.hypot(_gnDx, _gnDy);
}
/** Intersection points of two segments (crossings, tangencies, endpoints touching, overlap ends). */
/** Whether s, walked from its end e (at ue), leaves t (by eps) past `from` of its parameter, and not at an end of t (other than e). */
export const _lvPrev: [number, number] = [0, 0], _lvCur: [number, number] = [0, 0];
