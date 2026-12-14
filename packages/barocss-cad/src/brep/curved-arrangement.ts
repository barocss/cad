// Planar arrangement of line segments and circular arcs, and Booleans of the regions they bound
// (brep-core step 5). Circle intersections are irrational, so this one works in binary64 with a
// scale-relative tolerance: points within it are one vertex, and tangency is resolved by curvature.
// The structure matches the exact line arrangement (step 3): split, merge coincident pieces with
// their signed per-polygon counts, sort half-edges by tangent (then curvature) around vertices,
// trace faces, propagate windings from the unbounded face, select, trace boundaries.
//
// Tolerance: eps = CadNumericPolicy linear tolerance at the input scale. Points within eps are one
// vertex. Two carriers whose gap stays within eps across their near-touch are tangent: one vertex.
//
// Besides lines and arcs, a segment may be any smooth parametric curve (an ellipse, a sinusoid in a
// cylinder's domain, a quartic intersection): its crossings come from polylines refined by Newton's
// method, its area and crossings with a horizontal line by Gauss–Legendre and bisection.
import { linearToleranceMM } from '../numeric-policy.js';
import { isFrom, kernelRefusal, type KernelError } from '../core/barocss-error.js';
import {
  ToleranceLedger,
  type ToleranceGrowthRecord,
  type TolerancePolicyMode,
} from '../exact-proof/certified-predicates.js';
import {
  evaluateNurbs2D1,
  evaluateNurbs2D2,
  nurbs2Domain,
  restrictNurbs2Interval,
  type NurbsCurve2,
} from '../nurbs/curves/nurbs-subcurve-2d.js';

import type { XY } from '../types.js';
export type { XY };
/** Optional zero-allocation evaluator attached to tabulated domain curves (`(t, out) => void`). */
export type CurveEval2 = ((t: number) => XY) & { readonly into?: (t: number, out: [number, number]) => void };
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

const TWO_PI = 2 * Math.PI;
type ParamCurve = Extract<CurveSegment2, { kind: 'curve' }>;
const curveT = (s: ParamCurve, u: number) => s.t0 + (s.t1 - s.t0) * u;
export const segStart = (s: CurveSegment2): XY => s.kind === 'line' ? s.a : s.kind === 'curve' ? s.f(s.t0) : [s.c[0] + s.r * Math.cos(s.t0), s.c[1] + s.r * Math.sin(s.t0)];
export const segEnd = (s: CurveSegment2): XY => s.kind === 'line' ? s.b : s.kind === 'curve' ? s.f(s.t1) : [s.c[0] + s.r * Math.cos(s.t0 + s.sweep), s.c[1] + s.r * Math.sin(s.t0 + s.sweep)];
export const segAt = (s: CurveSegment2, u: number): XY => s.kind === 'line' ? [s.a[0] + (s.b[0] - s.a[0]) * u, s.a[1] + (s.b[1] - s.a[1]) * u]
  : s.kind === 'curve' ? s.f(curveT(s, u)) : [s.c[0] + s.r * Math.cos(s.t0 + s.sweep * u), s.c[1] + s.r * Math.sin(s.t0 + s.sweep * u)];
function segAtInto(s: CurveSegment2, u: number, out: [number, number]): void {
  if (s.kind === 'line') { out[0] = s.a[0] + (s.b[0] - s.a[0]) * u; out[1] = s.a[1] + (s.b[1] - s.a[1]) * u; return; }
  if (s.kind === 'curve') {
    const t = s.t0 + (s.t1 - s.t0) * u;
    if (s.f.into) { s.f.into(t, out); return; }
    const q = s.f(t); out[0] = q[0]; out[1] = q[1]; return;
  }
  const a = s.t0 + s.sweep * u;
  out[0] = s.c[0] + s.r * Math.cos(a); out[1] = s.c[1] + s.r * Math.sin(a);
}
const _isP: [number, number] = [0, 0], _isPu: [number, number] = [0, 0];
const _isQ: [number, number] = [0, 0], _isQv: [number, number] = [0, 0];
let _bMinX = new Float64Array(128), _bMaxX = new Float64Array(128);
let _bMinY = new Float64Array(128), _bMaxY = new Float64Array(128);
/** The same piece traversed the other way. */
export const segReverse = (s: CurveSegment2): CurveSegment2 => s.kind === 'line' ? { ...s, a: s.b, b: s.a } : s.kind === 'curve' ? { ...s, t0: s.t1, t1: s.t0 } : { ...s, t0: s.t0 + s.sweep, sweep: -s.sweep };
/** The sub-piece between parameters u0 < u1. */
function segPart(s: CurveSegment2, u0: number, u1: number, a: XY, b: XY): CurveSegment2 {
  return s.kind === 'line' ? { ...s, a, b } : s.kind === 'curve' ? { ...s, t0: curveT(s, u0), t1: curveT(s, u1) } : { ...s, t0: s.t0 + s.sweep * u0, sweep: s.sweep * (u1 - u0) };
}
// Gauss–Legendre on [0, 1] (8 points).
const GL8 = (() => {
  const x = [0.1834346424956498, 0.5255324099163290, 0.7966664774136267, 0.9602898564975363], w = [0.3626837833783620, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763];
  return [...x.map((v, i) => [(1 - v) / 2, w[i] / 2]), ...x.map((v, i) => [(1 + v) / 2, w[i] / 2])] as [number, number][];
})();
const _intP: [number, number] = [0, 0], _intA: [number, number] = [0, 0], _intB: [number, number] = [0, 0], _intD: [number, number] = [0, 0];
/** ∫ g(point, derivative) du over [0, 1] of a segment (zero-alloc evaluation via segAtInto). */
export function segIntegral(s: CurveSegment2, g: (p: XY, d: XY) => number): number { return integrate(s, g); }
function integrate(s: CurveSegment2, g: (p: XY, d: XY) => number): number {
  let acc = 0; const pieces = 16, h = 1e-6;
  if (s.kind === 'curve' && s.nurbs) {
    const dt = s.t1 - s.t0;
    for (let k = 0; k < pieces; k++) for (let gi = 0; gi < GL8.length; gi++) {
      const x = GL8[gi][0], w = GL8[gi][1];
      const u = (k + x) / pieces;
      const { point, derivative } = evaluateNurbs2D1(s.nurbs, s.t0 + dt * u);
      _intD[0] = derivative[0] * dt; _intD[1] = derivative[1] * dt;
      acc += g(point, _intD) * w / pieces;
    }
    return acc;
  }
  for (let k = 0; k < pieces; k++) for (let gi = 0; gi < GL8.length; gi++) {
    const x = GL8[gi][0], w = GL8[gi][1];
    const u = (k + x) / pieces;
    const ua = u > h ? u - h : 0, ub = u + h < 1 ? u + h : 1, invDu = 1 / (ub - ua);
    segAtInto(s, u, _intP); segAtInto(s, ua, _intA); segAtInto(s, ub, _intB);
    _intD[0] = (_intB[0] - _intA[0]) * invDu; _intD[1] = (_intB[1] - _intA[1]) * invDu;
    acc += g(_intP, _intD) * w / pieces;
  }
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
function nurbsHullOf(s: ParamCurve): { hull: XY[]; lo: XY; hi: XY } {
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
function hullsSeparated(A: readonly XY[], B: readonly XY[], eps: number): boolean {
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

function segmentConvexHull(s: CurveSegment2): readonly XY[] {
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
const areas = new WeakMap<CurveSegment2, number>();
const polyline = (s: CurveSegment2, n: number) => s.kind === 'curve' && n === CURVE_SAMPLES ? samplesOf(s) : Array.from({ length: n + 1 }, (_, k) => segAt(s, k / n));
/** A general curve's CURVE_SAMPLES + 1 samples and their box padded by the longest chord, once per segment. */
const sampled = new WeakMap<CurveSegment2, { ps: XY[]; lo: XY; hi: XY }>();
function samples(s: CurveSegment2) {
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
function denseSamples(s: CurveSegment2): { ps: XY[]; minY: number; maxY: number } {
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
function ringBox(ring: readonly CurveSegment2[]): readonly [number, number, number, number] {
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
const outsideBy = (b: readonly number[], p: XY, pad: number) => p[0] < b[0] - pad || p[0] > b[2] + pad || p[1] < b[1] - pad || p[1] > b[3] + pad;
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
const surelyOff = (s: CurveSegment2, p: XY, eps: number) => {
  if (s.kind !== 'curve') return false;
  if (s.nurbs) {
    const { hull, lo, hi } = nurbsHullOf(s);
    if (p[0] < lo[0] - eps || p[1] < lo[1] - eps || p[0] > hi[0] + eps || p[1] > hi[1] + eps) return true;
    return pointOutsideHull(p[0], p[1], hull, eps);
  }
  const { lo, hi } = samples(s);
  return p[0] < lo[0] - eps || p[1] < lo[1] - eps || p[0] > hi[0] + eps || p[1] > hi[1] + eps;
};
const CURVE_SAMPLES = 64;
/** Where liesAlong looks first: the middle, then the ends. */
const LIES_ALONG_FIRST: readonly number[] = [0.5, 0, 1];
/** The parameters crossingsAt reads a general curve at (those of its dense samples). */
const DENSE_US: readonly number[] = Array.from({ length: CURVE_SAMPLES * 2 + 1 }, (_, k) => k / (CURVE_SAMPLES * 2));
/** Area contribution ½∮(x dy − y dx) of a segment. */
export function segArea(s: CurveSegment2): number {
  if (s.kind === 'line') return (s.a[0] * s.b[1] - s.b[0] * s.a[1]) / 2;
  if (s.kind === 'curve') { let a = areas.get(s); if (a === undefined) { a = integrate(s, (p, d) => (p[0] * d[1] - p[1] * d[0]) / 2); areas.set(s, a); } return a; }
  const t1 = s.t0 + s.sweep;
  return (s.r * s.r * s.sweep + s.c[0] * s.r * (Math.sin(t1) - Math.sin(s.t0)) - s.c[1] * s.r * (Math.cos(t1) - Math.cos(s.t0))) / 2;
}
export const ringArea = (ring: readonly CurveSegment2[]) => ring.reduce((a, s) => a + segArea(s), 0);
export const regionArea = (r: CurveRegion2) => ringArea(r.outer) + r.holes.reduce((a, h) => a + ringArea(h), 0);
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
function polyBox(poly: readonly XY[]): readonly [number, number, number, number] {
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
function pointOutsidePolyBox(p: XY, b: readonly [number, number, number, number]): boolean {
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
function liesAlong(a: CurveSegment2, b: CurveSegment2, eps: number): boolean {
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
    const t = l2 > 0 ? Math.min(1, Math.max(0, ((px - a[0]) * dx + (py - a[1]) * dy) / l2)) : 0, ex = a[0] + t * dx - px, ey = a[1] + t * dy - py, d = ex * ex + ey * ey;
    if (d < d2) out.push({ k, d });
  }
  return out.sort((x, y) => x.d - y.d).map(x => x.k);
}
/** Exact IEEE-754 equivalent of `Math.hypot(dx, dy) <= eps`, avoiding libm hypot outside the 1e-10 boundary band. */
function hypotWithin(dx: number, dy: number, eps: number): boolean {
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
function pointWithinSegXY(s: CurveSegment2, px: number, py: number, eps: number): boolean {
  if (s.kind === 'line') {
    const ax = s.a[0], ay = s.a[1], bx = s.b[0], by = s.b[1];
    const pad = eps * (1 + 1e-9) + 1e-12 * (Math.abs(ax) + Math.abs(bx) + Math.abs(ay) + Math.abs(by));
    if ((ax > px + pad && bx > px + pad) || (ax < px - pad && bx < px - pad)) return false;
    if ((ay > py + pad && by > py + pad) || (ay < py - pad && by < py - pad)) return false;
    const dx = bx - ax, dy = by - ay;
    const u = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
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
    const u = Math.min(1, Math.max(0, dt / w));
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
function pointWithinSeg(s: CurveSegment2, p: XY, eps: number): boolean {
  return pointWithinSegXY(s, p[0], p[1], eps);
}
/** Distance from p to the segment (scalar fast paths avoid temporary [x, y] allocations). */
export function segDistance(s: CurveSegment2, p: XY): number {
  if (s.kind === 'line') {
    const ax = s.a[0], ay = s.a[1], dx = s.b[0] - ax, dy = s.b[1] - ay;
    const u = Math.min(1, Math.max(0, ((p[0] - ax) * dx + (p[1] - ay) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(ax + dx * u - p[0], ay + dy * u - p[1]);
  }
  if (s.kind === 'arc') {
    const u = Math.min(1, Math.max(0, paramOf(s, p)));
    const t = s.t0 + s.sweep * u;
    return Math.hypot(s.c[0] + s.r * Math.cos(t) - p[0], s.c[1] + s.r * Math.sin(t) - p[1]);
  }
  paramOf(s, p);
  return Math.hypot(_gnDx, _gnDy);
}
/** Intersection points of two segments (crossings, tangencies, endpoints touching, overlap ends). */
/** Whether s, walked from its end e (at ue), leaves t (by eps) past `from` of its parameter, and not at an end of t (other than e). */
const _lvPrev: [number, number] = [0, 0], _lvCur: [number, number] = [0, 0];
function leavesAwayFromEnds(s: CurveSegment2, t: CurveSegment2, e: XY, ue: number, from: number, eps: number, t0: XY, t1: XY): boolean {
  const dir = ue === 0 ? 1 : -1;
  segAtInto(s, ue + dir * from, _lvPrev);
  for (let k = 1; k <= 64; k++) {
    const x = from + (1 - from) * k / 64;
    segAtInto(s, ue + dir * x, _lvCur);
    if (!pointWithinSegXY(t, _lvCur[0], _lvCur[1], eps)) {
      const step = Math.hypot(_lvCur[0] - _lvPrev[0], _lvCur[1] - _lvPrev[1]) + eps;
      if (Math.hypot(t0[0] - e[0], t0[1] - e[1]) > eps && hypotWithin(t0[0] - _lvPrev[0], t0[1] - _lvPrev[1], step)) return false;
      if (Math.hypot(t1[0] - e[0], t1[1] - e[1]) > eps && hypotWithin(t1[0] - _lvPrev[0], t1[1] - _lvPrev[1], step)) return false;
      return true;
    }
    _lvPrev[0] = _lvCur[0]; _lvPrev[1] = _lvCur[1];
  }
  return false;
}
/**
 * Points shared by two segments where they run along each other (a curve and its copy over part of its length: two faces'
 * sections by one plane, D152): only the ends of each such run. Between consecutive points along s, the middle of s lying on t
 * makes them one run; its inner points were "crossings" found all along it, each a split of both curves into slivers.
 */
function overlapEnds(s: CurveSegment2, t: CurveSegment2, points: XY[], eps: number): XY[] {
  if (points.length < 3) return points;
  const at = points.map(p => ({ p, u: paramOf(s, p) })).sort((a, b) => a.u - b.u);
  const along = at.slice(0, -1).map((a, i) => { const q = segAt(s, (a.u + at[i + 1].u) / 2); return pointWithinSeg(t, q, eps); });
  return at.filter((_, i) => !(i > 0 && i < at.length - 1 && along[i - 1] && along[i])).map(a => a.p);
}
/**
 * A curve's polyline (n chords, `P`) with each chord within its own length of `line` (its middle beside the line's
 * length) cut in eighths, and the parameters of its points (RB K9, D187).
 */
function grazePolyline(seg: CurveSegment2, P: readonly XY[], n: number, line: Extract<CurveSegment2, { kind: 'line' }>): { points: XY[]; us: number[] } {
  const dx = line.b[0] - line.a[0], dy = line.b[1] - line.a[1], l = Math.hypot(dx, dy), points: XY[] = [P[0]], us: number[] = [0];
  for (let i = 0; i < n; i++) {
    const a = P[i], b = P[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l > 0 && L > 0) {
      const sa = (dx * (a[1] - line.a[1]) - dy * (a[0] - line.a[0])) / l, sb = (dx * (b[1] - line.a[1]) - dy * (b[0] - line.a[0])) / l;
      // (Along the line's own length, not its extension: the chord's middle projects within it.)
      const f = ((a[0] + b[0]) / 2 - line.a[0]) * dx / (l * l) + ((a[1] + b[1]) / 2 - line.a[1]) * dy / (l * l);
      if (Math.min(Math.abs(sa), Math.abs(sb)) <= L && f >= 0 && f <= 1) for (let k = 1; k < 8; k++) { const u = (i + k / 8) / n; points.push(segAt(seg, u)); us.push(u); }
    }
    points.push(b); us.push((i + 1) / n);
  }
  return { points, us };
}
/**
 * The points where `curve` crosses `line`: its signed distance bisected between the refined points where it changes sign
 * (D187). Where both sides lie within `eps` of the line the curve runs along it (an overlap, its ends found apart): no
 * crossing there; a sample exactly on the line, coming from off it, is one.
 */
function grazeCrossings(curve: CurveSegment2, line: Extract<CurveSegment2, { kind: 'line' }>, R: { points: XY[]; us: number[] }, eps: number): XY[] {
  const dx = line.b[0] - line.a[0], dy = line.b[1] - line.a[1], l = Math.hypot(dx, dy), out: XY[] = [];
  if (!(l > 0)) return out;
  let lastU = R.us[0], lastD = (dx * (R.points[0][1] - line.a[1]) - dy * (R.points[0][0] - line.a[0])) / l;
  for (let i = 1; i < R.points.length; i++) {
    const p = R.points[i], d = (dx * (p[1] - line.a[1]) - dy * (p[0] - line.a[0])) / l, u = R.us[i];
    if (Math.abs(d) <= eps && Math.abs(lastD) <= eps) { lastU = u; lastD = d; continue; }
    if (d === 0) out.push(p);
    else if (lastD !== 0 && (d > 0) !== (lastD > 0)) {
      let lo = lastU, hi = u, dl = lastD;
      for (let it = 0; it < 60; it++) {
        const m = (lo + hi) / 2;
        segAtInto(curve, m, _lvCur);
        const dm = (dx * (_lvCur[1] - line.a[1]) - dy * (_lvCur[0] - line.a[0])) / l;
        if (dm === 0) { lo = hi = m; break; }
        if ((dm > 0) === (dl > 0)) { lo = m; dl = dm; } else hi = m;
      }
      out.push(segAt(curve, (lo + hi) / 2));
    }
    lastU = u; lastD = d;
  }
  return out;
}
/**
 * Whether s crosses t at (u on s, v on t): s's points a little before and after u (1e-3 of its parameter, inside it) lie
 * on opposite sides of t's tangent line there, each more than eps off it.
 */
function crossesAt(s: CurveSegment2, t: CurveSegment2, u: number, v: number, eps: number): boolean {
  const Q = segAt(t, v), Q1 = segAt(t, Math.min(1, v + 1e-6)), Q0 = segAt(t, Math.max(0, v - 1e-6)), tx = Q1[0] - Q0[0], ty = Q1[1] - Q0[1], l = Math.hypot(tx, ty);
  if (!(l > 0)) return false;
  const a = segAt(s, Math.max(0, u - 1e-3)), b = segAt(s, Math.min(1, u + 1e-3));
  const da = (tx * (a[1] - Q[1]) - ty * (a[0] - Q[0])) / l, db = (tx * (b[1] - Q[1]) - ty * (b[0] - Q[0])) / l;
  return Math.abs(da) > eps && Math.abs(db) > eps && (da > 0) !== (db > 0);
}
function pushIntersectionEnds(s: CurveSegment2, t: CurveSegment2, eps: number, out: XY[]): void {
  const s0 = segStart(s), s1 = segEnd(s), t0 = segStart(t), t1 = segEnd(t);
  if (pointWithinSeg(t, s0, eps) && pointWithinSeg(s, s0, eps)) out.push(s0);
  if (pointWithinSeg(t, s1, eps) && pointWithinSeg(s, s1, eps)) out.push(s1);
  if (pointWithinSeg(s, t0, eps) && pointWithinSeg(t, t0, eps)) out.push(t0);
  if (pointWithinSeg(s, t1, eps) && pointWithinSeg(t, t1, eps)) out.push(t1);
}
export function intersectSegments(s: CurveSegment2, t: CurveSegment2, eps: number, graze = false): XY[] {
  const out: XY[] = [];
  if (s.kind === 'curve' || t.kind === 'curve') {
    // Fast NURBS control-polygon convex-hull pruning via 2D SAT (#1543).
    if ((s.kind === 'curve' && s.nurbs) || (t.kind === 'curve' && t.nurbs)) {
      if (hullsSeparated(segmentConvexHull(s), segmentConvexHull(t), 2 * eps)) return out;
    }
    // (One lying along the other — every one of its 65 samples within eps of it: a contact curve cut twice, from the face
    // that made it and from a coincident face's boundary — shares with it only the ends of their run. The search below
    // found points all along such a pair, each tested for a touch by walking the rest of the curve, and overlapEnds then
    // dropped them all: 93 % of a face-fillet restore's arrangement time, for the same points within eps.)
    if (liesAlong(s, t, eps) || liesAlong(t, s, eps)) { pushIntersectionEnds(s, t, eps, out); return overlapEnds(s, t, out, eps); }
    // Polyline crossings refined by Newton's method on A(u) − B(v) = 0.
    const ns = s.kind === 'line' ? 1 : s.kind === 'curve' ? CURVE_SAMPLES : Math.max(4, Math.ceil(Math.abs(s.sweep) / (Math.PI / 32)));
    const nt = t.kind === 'line' ? 1 : t.kind === 'curve' ? CURVE_SAMPLES : Math.max(4, Math.ceil(Math.abs(t.sweep) / (Math.PI / 32)));
    const A0 = polyline(s, ns), B0 = polyline(t, nt);
    // (`graze`, a curve against a line: the curve's signed distance from the line, on its polyline with each chord within
    // its own length of the line cut in eighths, bisected at each change of sign. The curve can cross the line twice
    // inside one chord — a shallow graze of 10 µm over 0.6 mm, 1 µm over 0.16 mm, crossing at 3e-5 rad — where the
    // chord misses both and Newton, so near tangency, lands both seeds on one root. RB K9, D187.)
    if (graze && (s.kind === 'line') !== (t.kind === 'line')) {
      const curve = s.kind === 'line' ? t : s, line = (s.kind === 'line' ? s : t) as Extract<CurveSegment2, { kind: 'line' }>;
      const R = grazePolyline(curve, curve === s ? A0 : B0, curve === s ? ns : nt, line);
      const gc = grazeCrossings(curve, line, R, eps);
      for (let i = 0; i < gc.length; i++) { const p = gc[i]; if (pointWithinSeg(s, p, eps) && pointWithinSeg(t, p, eps)) out.push(p); }
      pushIntersectionEnds(s, t, eps, out); return overlapEnds(s, t, out, eps);
    }
    const A = A0, B = B0;
    // Precompute 0.26-padded chord AABBs of B into reusable scratch buffers to reject >98% of non-overlapping chord pairs with zero allocations.
    if (nt > _bMinX.length) {
      _bMinX = new Float64Array(nt); _bMaxX = new Float64Array(nt);
      _bMinY = new Float64Array(nt); _bMaxY = new Float64Array(nt);
    }
    const bMinX = _bMinX, bMaxX = _bMaxX, bMinY = _bMinY, bMaxY = _bMaxY;
    for (let j = 0; j < nt; j++) {
      const rx = B[j][0], ry = B[j][1], wx = B[j + 1][0], wy = B[j + 1][1];
      const padX = Math.abs(wx - rx) * 0.26, padY = Math.abs(wy - ry) * 0.26;
      bMinX[j] = (rx < wx ? rx : wx) - padX; bMaxX[j] = (rx > wx ? rx : wx) + padX;
      bMinY[j] = (ry < wy ? ry : wy) - padY; bMaxY[j] = (ry > wy ? ry : wy) + padY;
    }
    const sNurbs = s.kind === 'curve' && s.nurbs ? s.nurbs : null;
    const tNurbs = t.kind === 'curve' && t.nurbs ? t.nurbs : null;
    const dtS = sNurbs ? (s as ParamCurve).t1 - (s as ParamCurve).t0 : 0;
    const dtT = tNurbs ? (t as ParamCurve).t1 - (t as ParamCurve).t0 : 0;
    const sT0 = sNurbs ? (s as ParamCurve).t0 : 0;
    const tT0 = tNurbs ? (t as ParamCurve).t0 : 0;
    // Precompute endpoints and lazy end-on-other flags once per intersectSegments(s, t) call.
    const s0 = segStart(s), s1 = segEnd(s), t0 = segStart(t), t1 = segEnd(t);
    let s0OnT: boolean | undefined, s1OnT: boolean | undefined, t0OnS: boolean | undefined, t1OnS: boolean | undefined;
    const rejected: XY[] = [];
    const checkTouchST = (u: number, m: XY): boolean => {
      const mx = m[0], my = m[1];
      if (hypotWithin(s0[0] - mx, s0[1] - my, eps) || hypotWithin(s1[0] - mx, s1[1] - my, eps)
        || hypotWithin(t0[0] - mx, t0[1] - my, eps) || hypotWithin(t1[0] - mx, t1[1] - my, eps)) return false;
      if (u <= 0.25) {
        s0OnT ??= pointWithinSeg(t, s0, eps);
        if (s0OnT) {
          let hug = true;
          for (let k = 1; k < 8 && hug; k++) hug = pointWithinSeg(t, segAt(s, u * k / 8), eps);
          if (hug && leavesAwayFromEnds(s, t, s0, 0, u, eps, t0, t1)) return true;
        }
      }
      if (1 - u <= 0.25) {
        s1OnT ??= pointWithinSeg(t, s1, eps);
        if (s1OnT) {
          let hug = true;
          for (let k = 1; k < 8 && hug; k++) hug = pointWithinSeg(t, segAt(s, 1 + (u - 1) * k / 8), eps);
          if (hug && leavesAwayFromEnds(s, t, s1, 1, 1 - u, eps, t0, t1)) return true;
        }
      }
      return false;
    };
    const checkTouchTS = (v: number, m: XY): boolean => {
      const mx = m[0], my = m[1];
      if (hypotWithin(s0[0] - mx, s0[1] - my, eps) || hypotWithin(s1[0] - mx, s1[1] - my, eps)
        || hypotWithin(t0[0] - mx, t0[1] - my, eps) || hypotWithin(t1[0] - mx, t1[1] - my, eps)) return false;
      if (v <= 0.25) {
        t0OnS ??= pointWithinSeg(s, t0, eps);
        if (t0OnS) {
          let hug = true;
          for (let k = 1; k < 8 && hug; k++) hug = pointWithinSeg(s, segAt(t, v * k / 8), eps);
          if (hug && leavesAwayFromEnds(t, s, t0, 0, v, eps, s0, s1)) return true;
        }
      }
      if (1 - v <= 0.25) {
        t1OnS ??= pointWithinSeg(s, t1, eps);
        if (t1OnS) {
          let hug = true;
          for (let k = 1; k < 8 && hug; k++) hug = pointWithinSeg(s, segAt(t, 1 + (v - 1) * k / 8), eps);
          if (hug && leavesAwayFromEnds(t, s, t1, 1, 1 - v, eps, s0, s1)) return true;
        }
      }
      return false;
    };
    for (let i = 0; i < ns; i++) {
      const px = A[i][0], py = A[i][1], qx = A[i + 1][0], qy = A[i + 1][1];
      const d1x = qx - px, d1y = qy - py;
      const apx = Math.abs(d1x) * 0.26, apy = Math.abs(d1y) * 0.26;
      const aMinX = (px < qx ? px : qx) - apx, aMaxX = (px > qx ? px : qx) + apx;
      const aMinY = (py < qy ? py : qy) - apy, aMaxY = (py > qy ? py : qy) + apy;
      for (let j = 0; j < nt; j++) {
        if (aMaxX < bMinX[j] || bMaxX[j] < aMinX || aMaxY < bMinY[j] || bMaxY[j] < aMinY) continue;
        const rx = B[j][0], ry = B[j][1], d2x = B[j + 1][0] - rx, d2y = B[j + 1][1] - ry;
        const den = d1x * d2y - d1y * d2x;
        if (Math.abs(den) < 1e-300) continue;
        const ex = rx - px, ey = ry - py;
        const a = (ex * d2y - ey * d2x) / den, b = (ex * d1y - ey * d1x) / den;
        if (a < -0.25 || a > 1.25 || b < -0.25 || b > 1.25) continue;
        let u = (i + Math.min(1, Math.max(0, a))) / ns, v = (j + Math.min(1, Math.max(0, b))) / nt;
        const fromEnd = u === 1 || v === 1;
        for (let it = 0; it < 30; it++) {
          let px0: number, py0: number, qx0: number, qy0: number, j00: number, j10: number, j01: number, j11: number;
          if (sNurbs) {
            const dS = evaluateNurbs2D1(sNurbs, sT0 + dtS * u);
            px0 = dS.point[0]; py0 = dS.point[1]; j00 = dS.derivative[0] * dtS; j10 = dS.derivative[1] * dtS;
          } else {
            segAtInto(s, u, _isP);
            px0 = _isP[0]; py0 = _isP[1];
            const h = 1e-7, hu = Math.min(1, u + h) - u || -h;
            segAtInto(s, u + hu, _isPu);
            j00 = (_isPu[0] - px0) / hu; j10 = (_isPu[1] - py0) / hu;
          }
          if (tNurbs) {
            const dT = evaluateNurbs2D1(tNurbs, tT0 + dtT * v);
            qx0 = dT.point[0]; qy0 = dT.point[1]; j01 = -dT.derivative[0] * dtT; j11 = -dT.derivative[1] * dtT;
          } else {
            segAtInto(t, v, _isQ);
            qx0 = _isQ[0]; qy0 = _isQ[1];
            const h = 1e-7, hv = Math.min(1, v + h) - v || -h;
            segAtInto(t, v + hv, _isQv);
            j01 = -(_isQv[0] - qx0) / hv; j11 = -(_isQv[1] - qy0) / hv;
          }
          const fx = px0 - qx0, fy = py0 - qy0;
          // (Started at an end that already meets the other segment, it stays there: the end is the point.)
          if (it === 0 && (u === 1 || v === 1) && hypotWithin(fx, fy, eps)) break;
          const det = j00 * j11 - j01 * j10;
          if (Math.abs(det) < 1e-300) break;
          const du = (fx * j11 - fy * j01) / det, dv = (j00 * fy - j10 * fx) / det;
          // (Held where it is by the clamp — the step points past an end — it would only repeat itself: done.)
          const nu = Math.min(1, Math.max(0, u - du)), nv = Math.min(1, Math.max(0, v - dv)), held = nu === u && nv === v;
          u = nu; v = nv;
          if (held || (Math.abs(du) < 1e-15 && Math.abs(dv) < 1e-15)) break;
        }
        segAtInto(s, u, _isP); segAtInto(t, v, _isQ);
        // (Found from an end — searched on from it since D259 — a point counts only where the two cross: a near-tangent
        // touch beside an end, as a fillet's section along its wall, was a point the search from there never reached.)
        if (fromEnd && u !== 1 && v !== 1 && !crossesAt(s, t, u, v, eps)) continue;
        if (hypotWithin(_isP[0] - _isQ[0], _isP[1] - _isQ[1], eps)) {
          const m: XY = [(_isP[0] + _isQ[0]) / 2, (_isP[1] + _isQ[1]) / 2];
          let dup = false;
          for (let oi = 0; oi < out.length; oi++) { if (hypotWithin(out[oi][0] - m[0], out[oi][1] - m[1], eps)) { dup = true; break; } }
          if (!dup) for (let ri = 0; ri < rejected.length; ri++) { if (hypotWithin(rejected[ri][0] - m[0], rejected[ri][1] - m[1], eps)) { dup = true; break; } }
          if (!dup) {
            if (checkTouchST(u, m) || checkTouchTS(v, m)) rejected.push(m);
            else if (pointWithinSeg(s, m, eps) && pointWithinSeg(t, m, eps)) out.push(m);
          }
        }
      }
    }
    pushIntersectionEnds(s, t, eps, out); return overlapEnds(s, t, out, eps);
  }
  if (s.kind === 'line' && t.kind === 'line') {
    const d1x = s.b[0] - s.a[0], d1y = s.b[1] - s.a[1], d2x = t.b[0] - t.a[0], d2y = t.b[1] - t.a[1], den = d1x * d2y - d1y * d2x;
    const len = Math.hypot(d1x, d1y) * Math.hypot(d2x, d2y);
    if (Math.abs(den) <= 1e-12 * len) { pushIntersectionEnds(s, t, eps, out); return out; } // parallel (and possibly overlapping)
    const wx = t.a[0] - s.a[0], wy = t.a[1] - s.a[1], u = (wx * d2y - wy * d2x) / den;
    const ix = s.a[0] + d1x * u, iy = s.a[1] + d1y * u;
    if (pointWithinSegXY(s, ix, iy, eps) && pointWithinSegXY(t, ix, iy, eps)) out.push([ix, iy]);
    pushIntersectionEnds(s, t, eps, out); return out;
  }
  if (s.kind === 'arc' && t.kind === 'arc') {
    const dx = t.c[0] - s.c[0], dy = t.c[1] - s.c[1], d = Math.hypot(dx, dy);
    if (d <= eps) { pushIntersectionEnds(s, t, eps, out); return out; } // concentric: overlap only if same radius; ends cover touching
    const a = (s.r * s.r - t.r * t.r + d * d) / (2 * d), h2 = s.r * s.r - a * a, band = 2 * eps * Math.min(s.r, t.r);
    if (h2 < -band) { pushIntersectionEnds(s, t, eps, out); return out; }
    // (Inside the tangency band the circles meet at one touching point — unless they truly overlap by half eps or more
    // with their two crossings more than eps apart: a lens at least eps/2 thick but thinner than 2 eps (#30866). The
    // surfaces the circles come from cross there along two curves, so the arrangement splits at both and leaves the
    // zero-area lens to be dropped; collapsed to one point, the circles shared no vertex (the point merged into either
    // end within eps of it, the ends themselves more than eps apart) and their nesting was decided by a point off by the
    // lens — a disc kept whole, or the wrong one. A tangency built to rounding, a far thinner lens, stays one point.)
    const lens = Math.min(Math.abs(s.r + t.r - d), Math.abs(d - Math.abs(s.r - t.r)));
    const h = h2 > band || (h2 > 0 && 4 * h2 > eps * eps && 2 * lens >= eps) ? Math.sqrt(h2) : 0, mx = s.c[0] + a * dx / d, my = s.c[1] + a * dy / d;
    const x1 = mx + h * dy / d, y1 = my - h * dx / d;
    if (pointWithinSegXY(s, x1, y1, eps) && pointWithinSegXY(t, x1, y1, eps)) out.push([x1, y1]);
    if (h > 0) {
      const x2 = mx - h * dy / d, y2 = my + h * dx / d;
      if (pointWithinSegXY(s, x2, y2, eps) && pointWithinSegXY(t, x2, y2, eps)) out.push([x2, y2]);
    }
    pushIntersectionEnds(s, t, eps, out); return out;
  }
  const line = (s.kind === 'line' ? s : t) as Extract<CurveSegment2, { kind: 'line' }>, arc = (s.kind === 'arc' ? s : t) as Extract<CurveSegment2, { kind: 'arc' }>;
  const dx = line.b[0] - line.a[0], dy = line.b[1] - line.a[1], l = Math.hypot(dx, dy), ux = dx / l, uy = dy / l;
  const fx = line.a[0] - arc.c[0], fy = line.a[1] - arc.c[1], proj = fx * ux + fy * uy, dist2 = fx * fx + fy * fy - proj * proj, h2 = arc.r * arc.r - dist2;
  const band = 2 * eps * arc.r;
  if (h2 >= -band) {
    const h = h2 > band ? Math.sqrt(h2) : 0;
    if (h > 0) {
      const k1 = -proj - h, x1 = line.a[0] + ux * k1, y1 = line.a[1] + uy * k1;
      if (pointWithinSegXY(s, x1, y1, eps) && pointWithinSegXY(t, x1, y1, eps)) out.push([x1, y1]);
      const k2 = -proj + h, x2 = line.a[0] + ux * k2, y2 = line.a[1] + uy * k2;
      if (pointWithinSegXY(s, x2, y2, eps) && pointWithinSegXY(t, x2, y2, eps)) out.push([x2, y2]);
    } else {
      const k0 = -proj, x0 = line.a[0] + ux * k0, y0 = line.a[1] + uy * k0;
      if (pointWithinSegXY(s, x0, y0, eps) && pointWithinSegXY(t, x0, y0, eps)) out.push([x0, y0]);
    }
  }
  pushIntersectionEnds(s, t, eps, out); return out;
}

/**
 * A segment's box into `out` (x0, y0, x1, y1): a line's ends, an arc's whole circle, a general curve's samples padded by its
 * longest chord (the box `surelyOff` tests against).
 */
function boxInto(s: CurveSegment2, out: Float64Array): void {
  if (s.kind === 'line') { out[0] = Math.min(s.a[0], s.b[0]); out[1] = Math.min(s.a[1], s.b[1]); out[2] = Math.max(s.a[0], s.b[0]); out[3] = Math.max(s.a[1], s.b[1]); return; }
  if (s.kind === 'arc') { out[0] = s.c[0] - s.r; out[1] = s.c[1] - s.r; out[2] = s.c[0] + s.r; out[3] = s.c[1] + s.r; return; }
  if (s.nurbs) { const { lo, hi } = nurbsHullOf(s); out[0] = lo[0]; out[1] = lo[1]; out[2] = hi[0]; out[3] = hi[1]; return; }
  const { lo, hi } = samples(s); out[0] = lo[0]; out[1] = lo[1]; out[2] = hi[0]; out[3] = hi[1];
}
const boxS = new Float64Array(4), boxT = new Float64Array(4);
/**
 * Whether two segments' boxes lie more than 4 eps apart, so that `intersectSegments(s, t, eps)` finds nothing: every point
 * it keeps lies within eps of both (and inside a general curve's box padded by eps). 4 eps rather than 2 leaves room for
 * the rounding of the nearest points it measures to. (K13, D242.)
 */
export function segmentsApart(s: CurveSegment2, t: CurveSegment2, eps: number): boolean {
  boxInto(s, boxS); boxInto(t, boxT);
  const m = 4 * eps;
  return boxT[0] - boxS[2] > m || boxS[0] - boxT[2] > m || boxT[1] - boxS[3] > m || boxS[1] - boxT[3] > m;
}

type Piece = { seg: CurveSegment2; polygon: number };
// seg runs u → v. Pieces are added in input order, so a piece shared by both operands keeps the first one's tag.
interface Edge { u: number; v: number; seg: CurveSegment2; c0: number; c1: number; extraCount: Map<number, number> | null }
interface Half { from: number; to: number; edge: number; twin: number; next: number; face: number }

/**
 * Arcs over half a turn are split in two, so no piece starts and ends at one vertex. (Over by more than rounding, as
 * `simplify` keeps them: a half circle read back from a stitched edge came out one ulp past π after six Booleans and was
 * split at its top, an extra vertex on an edge no cut touched; rounded plate + bosses, D282.)
 */
const halves = (s: CurveSegment2): CurveSegment2[] => {
  if (s.kind === 'arc' && Math.abs(s.sweep) > Math.PI + 1e-12) return [{ ...s, sweep: s.sweep / 2 }, { ...s, t0: s.t0 + s.sweep / 2, sweep: s.sweep / 2 }];
  // A closed parametric curve becomes two pieces.
  if (s.kind === 'curve') { const a = segStart(s), b = segEnd(s); if (Math.hypot(a[0] - b[0], a[1] - b[1]) <= 1e-9 * (1 + Math.abs(a[0]) + Math.abs(a[1]))) { const m = (s.t0 + s.t1) / 2; return [{ ...s, t1: m }, { ...s, t0: m }]; } }
  return [s];
};
/** The arrangement tolerance for a set of rings. */
export function curveTolerance(rings: readonly (readonly CurveSegment2[])[]): number {
  let scale = 0;
  for (const ring of rings) for (const s of ring) for (const q of s.kind === 'line' ? [s.a, s.b] : s.kind === 'curve' ? polyline(s, 8) : [[Math.abs(s.c[0]) + s.r, Math.abs(s.c[1]) + s.r] as XY]) scale = Math.max(scale, Math.abs(q[0]), Math.abs(q[1]));
  return linearToleranceMM(scale);
}

/** Whether a segment is a traced curve's (a general curve not marked exact). */
const traced = (x: CurveSegment2) => x.kind === 'curve' && !(x as { exact?: boolean }).exact;
/**
 * A cut's end that meets nothing (one edge there) ends at the nearest vertex within 10 tolerances, or else at the nearest
 * point within 10 tolerances of another segment, which is split there; not a stub within 10 tolerances of its own edge's
 * other end, nor onto a vertex at that other end, nor, for a cut within 100 tolerances, onto a segment there (D251). Two
 * loose ends join within 100 tolerances, an exact cut's loose end a traced curve's segment within 100 (D255), and a traced
 * cut's end an exact segment within 20 (D261). Two cuts meeting where three surfaces meet are
 * each clipped against a different face's map of the same edge, and their ends, or an end and that edge, can land a few
 * tolerances apart: the face was then not divided. 10 tolerances is half the stitch's vertex merge radius, so no feature
 * the stitch keeps is joined away. (L4 fuzz 74, D237.)
 */
interface LooseEndAuditPolicy {
  readonly mode: TolerancePolicyMode;
  readonly ledger?: ToleranceLedger;
}

function recordOrRefuseLooseEndJoin(
  audit: LooseEndAuditPolicy | undefined,
  entityKind: 'arrangement-vertex' | 'arrangement-edge',
  entityId: string,
  eps: number,
  gap: number,
  dRecord: string,
  fuzzCase: string,
  reason: string,
): void {
  if (!audit || gap <= eps) return;
  if (audit.mode === 'refuse') {
    throw kernelRefusal(
      'curved-arrangement',
      'TOLERANCE_GROWTH_REFUSED',
      `Curved arrangement: ${entityKind} ${entityId} loose-end gap ${gap} mm exceeds base eps ${eps} mm under refuse policy (${dRecord}: ${reason})`,
    );
  }
  if (audit.ledger) {
    audit.ledger.record({
      entityKind,
      entityId,
      previousTolMM: eps,
      newTolMM: gap,
      measuredGapMM: gap,
      multiplier: gap / eps,
      reason,
      dRecord,
      fuzzCase,
      predicate: 'joinLooseEnds',
    });
  }
}

function joinLooseEnds(points: readonly XY[], edges: Edge[], eps: number, audit?: LooseEndAuditPolicy): void {
  const degree = new Int32Array(points.length);
  for (const e of edges) { degree[e.u]++; degree[e.v]++; }
  for (let v = 0; v < points.length; v++) {
    if (degree[v] !== 1) continue;
    let e = 0; while (edges[e].u !== v && edges[e].v !== v) e++;
    const other = edges[e].u === v ? edges[e].v : edges[e].u;
    // (A stub: a cut's tail a hair past a crossing it already has. Joined to the ring beside it, it made a sliver.)
    if (Math.hypot(points[other][0] - points[v][0], points[other][1] - points[v][1]) <= 10 * eps) continue;
    let best = -1, bd = 10 * eps;
    let joinRecord: { dRecord: string; fuzzCase: string; reason: string; gap: number } | null = null;
    for (let w = 0; w < points.length; w++) {
      if (w === v || w === other || degree[w] === 0) continue;
      const d = Math.hypot(points[w][0] - points[v][0], points[w][1] - points[v][1]);
      if (d <= bd) {
        bd = d; best = w;
        if (audit) joinRecord = { dRecord: 'D237', fuzzCase: 'L4 fuzz 20261023 #74/#170', reason: 'loose cut end joined to nearest arrangement vertex within 10*eps', gap: d };
      }
    }
    // (Two loose ends, each meeting nothing, join within 100 tolerances: the traced curves' own tolerance, within which the
    // stitch takes a ring's consecutive pieces to meet. A ruling clipped against a cylinder's traced trim ended 1e-4 short
    // of the ball's arc that goes on from there, and the box's face was not divided. L4 fuzz 20261025 #148, D255.)
    if (best < 0) for (let w = 0, d0 = 100 * eps; w < points.length; w++) {
      if (w === v || w === other || degree[w] !== 1) continue;
      const d = Math.hypot(points[w][0] - points[v][0], points[w][1] - points[v][1]);
      if (d <= d0) {
        d0 = d; best = w;
        if (audit) joinRecord = { dRecord: 'D255', fuzzCase: 'L4 fuzz 20261025 #148', reason: 'two degree-1 loose ends joined within 100*eps traced tolerance', gap: d };
      }
    }
    if (best >= 0) {
      if (joinRecord) recordOrRefuseLooseEndJoin(audit, 'arrangement-vertex', `v${v}->v${best}`, eps, joinRecord.gap, joinRecord.dRecord, joinRecord.fuzzCase, joinRecord.reason);
      if (edges[e].u === v) edges[e].u = best; else edges[e].v = best; degree[v] = 0; degree[best]++; continue;
    }
    const p = points[v];
    // (A segment at the other end is left out only for a short cut, its other end within 100 tolerances: a long cut whose
    // two ends both stop short of one segment — a ball's circle ending a tolerance short of its patch's seam at both
    // crossings, the first end's join splitting the seam there — ends on it at both. L4 fuzz 20261025 #170, D251.)
    const short = Math.hypot(points[other][0] - p[0], points[other][1] - p[1]) <= 100 * eps;
    // (An exact cut's loose end onto a traced curve's segment within 100 tolerances, the traced curve's own tolerance: a
    // ball's arc ending where a cylinder's traced trim lies 1e-4 off it left the ball's face undivided. L4 fuzz 20261025
    // #148, D255. A traced cut's end onto an exact segment within 20, the stitch's vertex merge radius: two balls' traced
    // circle ended 10.1 tolerances short of a ball's seam, 20261025 #170, D261; joined at 100, 20261026 #76's end (99.75
    // off) left an edge 1.2e-5 off its face. Traced onto traced keeps 10: joined so, a short traced cut 43 tolerances from
    // a traced trim made an edge used three times, 20261024 #55.)
    const tracedEnd = traced(edges[e].seg);
    let split = -1, at = 0, sd = 10 * eps, splitTracedSeg = false;
    for (let f = 0; f < edges.length; f++) {
      const g = edges[f], tracedSeg = traced(g.seg), reach = (tracedEnd ? (tracedSeg ? 10 : 20) : (tracedSeg ? 100 : 10)) * eps;
      if (f === e || g.u === v || g.v === v || (short && (g.u === other || g.v === other)) || surelyOff(g.seg, p, Math.max(sd, reach))) continue;
      const d = segDistance(g.seg, p); if (d > reach || (split >= 0 && d > sd)) continue;
      const u = paramOf(g.seg, p); if (u > 0 && u < 1) { sd = d; split = f; at = u; splitTracedSeg = tracedSeg; }
    }
    if (split < 0) continue;
    if (audit) {
      const dRecord = tracedEnd ? (splitTracedSeg ? 'D237' : 'D261') : (splitTracedSeg ? 'D255' : 'D237');
      const fuzzCase = dRecord === 'D261' ? 'L4 fuzz 20261025 #170' : dRecord === 'D255' ? 'L4 fuzz 20261025 #148' : 'L4 fuzz 20261023 #74';
      const reason = dRecord === 'D261'
        ? 'traced cut loose end split exact segment within 20*eps vertex merge radius'
        : dRecord === 'D255'
          ? 'exact cut loose end split traced segment within 100*eps traced tolerance'
          : 'loose cut end split target segment within 10*eps tolerance';
      recordOrRefuseLooseEndJoin(audit, 'arrangement-edge', `v${v}->e${split}`, eps, sd, dRecord, fuzzCase, reason);
    }
    const g = edges[split];
    edges.push({ u: v, v: g.v, seg: segPart(g.seg, at, 1, p, points[g.v]), c0: g.c0, c1: g.c1, extraCount: g.extraCount ? new Map(g.extraCount) : null });
    g.seg = segPart(g.seg, 0, at, points[g.u], p); g.v = v; degree[v] += 2;
  }
}
function arrange(rings: readonly { polygon: number; ring: readonly CurveSegment2[] }[], tolerance?: number, joinEnds = false, audit?: LooseEndAuditPolicy) {
  const pieces: Piece[] = [];
  for (const { polygon, ring } of rings) for (const seg of ring) for (const h of halves(seg)) pieces.push({ seg: h, polygon });
  const eps = tolerance ?? curveTolerance(rings.map(r => r.ring));
  // Vertices with a tolerance grid: pure 31-bit SMI keys in the common ±16384 range and inline single-vertex
  // values (>= 0) avoid HeapNumber + single-element Array allocations in hot lookups; multi-vertex cells spill
  // into `overflow` indexed by `-(raw + 1)`.
  const points: XY[] = [];
  const smiGrid = new Map<number, number>();
  const bigGrid = new Map<number, number>();
  const fallbackGrid = new Map<string, number>();
  const overflow: number[][] = [];
  const cell = eps * 64;
  const SMI_BIAS = 16384;
  const GRID_BIAS = 33554432, GRID_STRIDE = 67108864;
  const inIntGrid = (cx: number, cy: number) => cx >= -GRID_BIAS && cx < GRID_BIAS && cy >= -GRID_BIAS && cy < GRID_BIAS;
  const findInCell = (raw: number | undefined, px: number, py: number): number => {
    if (raw === undefined) return -1;
    if (raw >= 0) {
      const q = points[raw];
      return hypotWithin(q[0] - px, q[1] - py, eps) ? raw : -1;
    }
    const g = overflow[-raw - 1];
    for (let k = 0; k < g.length; k++) {
      const v = g[k], q = points[v];
      if (hypotWithin(q[0] - px, q[1] - py, eps)) return v;
    }
    return -1;
  };
  const insertSmi = (key: number, v: number): void => {
    const prev = smiGrid.get(key);
    if (prev === undefined) { smiGrid.set(key, v); return; }
    if (prev >= 0) { smiGrid.set(key, -(overflow.length + 1)); overflow.push([prev, v]); }
    else overflow[-prev - 1].push(v);
  };
  const insertBig = (key: number, v: number): void => {
    const prev = bigGrid.get(key);
    if (prev === undefined) { bigGrid.set(key, v); return; }
    if (prev >= 0) { bigGrid.set(key, -(overflow.length + 1)); overflow.push([prev, v]); }
    else overflow[-prev - 1].push(v);
  };
  const insertFallback = (key: string, v: number): void => {
    const prev = fallbackGrid.get(key);
    if (prev === undefined) { fallbackGrid.set(key, v); return; }
    if (prev >= 0) { fallbackGrid.set(key, -(overflow.length + 1)); overflow.push([prev, v]); }
    else overflow[-prev - 1].push(v);
  };
  const vid = (p: XY) => {
    // (Neighbour cells only where p lies within 2 eps of their side: a cell is 64 eps wide, the rest hold no point within
    // eps. The same first point as a look at all nine.)
    const px = p[0], py = p[1], gx = Math.floor(px / cell), gy = Math.floor(py / cell), r = 2 * eps;
    const x0 = px - gx * cell <= r ? -1 : 0, x1 = (gx + 1) * cell - px <= r ? 1 : 0, y0 = py - gy * cell <= r ? -1 : 0, y1 = (gy + 1) * cell - py <= r ? 1 : 0;
    if (x0 === 0 && x1 === 0 && y0 === 0 && y1 === 0 && gx >= -SMI_BIAS && gx < SMI_BIAS && gy >= -SMI_BIAS && gy < SMI_BIAS) {
      const key = ((gx + SMI_BIAS) << 15) | (gy + SMI_BIAS);
      const raw = smiGrid.get(key);
      if (raw !== undefined) {
        const hit = findInCell(raw, px, py);
        if (hit >= 0) return hit;
        const v = points.length; points.push(p);
        if (raw >= 0) { smiGrid.set(key, -(overflow.length + 1)); overflow.push([raw, v]); }
        else overflow[-raw - 1].push(v);
        return v;
      }
      const v = points.length; points.push(p); smiGrid.set(key, v); return v;
    }
    if (gx + x0 >= -SMI_BIAS && gx + x1 < SMI_BIAS && gy + y0 >= -SMI_BIAS && gy + y1 < SMI_BIAS) {
      for (let i = x0; i <= x1; i++) {
        const bx = (gx + i + SMI_BIAS) << 15;
        for (let j = y0; j <= y1; j++) {
          const hit = findInCell(smiGrid.get(bx | (gy + j + SMI_BIAS)), px, py);
          if (hit >= 0) return hit;
        }
      }
      const v = points.length; points.push(p);
      insertSmi(((gx + SMI_BIAS) << 15) | (gy + SMI_BIAS), v);
      return v;
    }
    for (let i = x0; i <= x1; i++) {
      const cx = gx + i;
      for (let j = y0; j <= y1; j++) {
        const cy = gy + j;
        const raw = (cx >= -SMI_BIAS && cx < SMI_BIAS && cy >= -SMI_BIAS && cy < SMI_BIAS)
          ? smiGrid.get(((cx + SMI_BIAS) << 15) | (cy + SMI_BIAS))
          : inIntGrid(cx, cy) ? bigGrid.get((cx + GRID_BIAS) * GRID_STRIDE + (cy + GRID_BIAS)) : fallbackGrid.get(cx + ',' + cy);
        const hit = findInCell(raw, px, py);
        if (hit >= 0) return hit;
      }
    }
    const v = points.length; points.push(p);
    if (gx >= -SMI_BIAS && gx < SMI_BIAS && gy >= -SMI_BIAS && gy < SMI_BIAS) {
      insertSmi(((gx + SMI_BIAS) << 15) | (gy + SMI_BIAS), v);
    } else if (inIntGrid(gx, gy)) {
      insertBig((gx + GRID_BIAS) * GRID_STRIDE + (gy + GRID_BIAS), v);
    } else {
      insertFallback(gx + ',' + gy, v);
    }
    return v;
  };
  const cuts = pieces.map(p => [segStart(p.seg), segEnd(p.seg)]);
  // (A general curve's box is its samples' padded by its longest chord: the samples' own box missed a cut that ends on
  // the curve where it bulges between two samples, 3 µm past them, and the crossing was never looked for. L4 fuzz 173,
  // D207.)
  const n = pieces.length;
  const minX = new Float64Array(n), minY = new Float64Array(n), maxX = new Float64Array(n), maxY = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const s = pieces[i].seg;
    if (s.kind === 'line') {
      const ax = s.a[0], ay = s.a[1], bx = s.b[0], by = s.b[1];
      minX[i] = (ax < bx ? ax : bx) - eps;
      minY[i] = (ay < by ? ay : by) - eps;
      maxX[i] = (ax > bx ? ax : bx) + eps;
      maxY[i] = (ay > by ? ay : by) + eps;
    } else if (s.kind === 'arc') {
      const r = Math.abs(s.r);
      minX[i] = s.c[0] - r - eps;
      minY[i] = s.c[1] - r - eps;
      maxX[i] = s.c[0] + r + eps;
      maxY[i] = s.c[1] + r + eps;
    } else {
      const { lo, hi } = samples(s);
      minX[i] = lo[0] - eps;
      minY[i] = lo[1] - eps;
      maxX[i] = hi[0] + eps;
      maxY[i] = hi[1] + eps;
    }
  }
  if (n <= 24) {
    for (let i = 0; i < n; i++) {
      const ax0 = minX[i], ay0 = minY[i], ax1 = maxX[i], ay1 = maxY[i];
      for (let j = i + 1; j < n; j++) {
        if (ax1 < minX[j] || maxX[j] < ax0 || ay1 < minY[j] || maxY[j] < ay0) continue;
        const pts = intersectSegments(pieces[i].seg, pieces[j].seg, eps);
        for (let k = 0; k < pts.length; k++) { cuts[i].push(pts[k]); cuts[j].push(pts[k]); }
      }
    }
  } else {
    const order = new Int32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    order.sort((a, b) => minX[a] - minX[b] || a - b);
    // Sweep on minX and process overlapping pairs in canonical (lo, hi) order so vertex registration is bit-identical.
    const pairs: number[] = [];
    for (let ai = 0; ai < n; ai++) {
      const i = order[ai], ax1 = maxX[i], ay0 = minY[i], ay1 = maxY[i];
      for (let bi = ai + 1; bi < n; bi++) {
        const j = order[bi];
        if (minX[j] > ax1) break;
        if (ay1 < minY[j] || maxY[j] < ay0) continue;
        const lo = i < j ? i : j, hi = i < j ? j : i;
        pairs.push(lo * n + hi);
      }
    }
    pairs.sort((a, b) => a - b);
    for (let p = 0; p < pairs.length; p++) {
      const code = pairs[p], lo = Math.floor(code / n), hi = code - lo * n;
      const pts = intersectSegments(pieces[lo].seg, pieces[hi].seg, eps);
      for (let k = 0; k < pts.length; k++) { cuts[lo].push(pts[k]); cuts[hi].push(pts[k]); }
    }
  }
  // Coincident pieces share endpoints and a midpoint (within tolerance).
  const edges: Edge[] = [], edgesBetween = new Map<number, number[]>();
  const eps4 = 4 * eps;
  const addSubEdge = (pc: Piece, u0: number, v0: number, u1: number, v1: number) => {
    const seg = segPart(pc.seg, u0, u1, points[v0], points[v1]);
    const forward = v0 < v1, lo = forward ? v0 : v1, hi = forward ? v1 : v0;
    const key = lo * 67108864 + hi;
    let list = edgesBetween.get(key);
    let e = -1;
    if (list !== undefined) {
      let mid: XY | undefined;
      for (let li = 0; li < list.length; li++) {
        const k = list[li], ekSeg = edges[k].seg;
        if (seg.kind === 'line' && ekSeg.kind === 'line') { e = k; break; }
        if (mid === undefined) mid = segAt(seg, 0.5);
        if (pointWithinSeg(ekSeg, mid, eps4)) { e = k; break; }
      }
    }
    if (e < 0) {
      e = edges.length;
      edges.push({ u: lo, v: hi, seg: forward ? seg : segReverse(seg), c0: 0, c1: 0, extraCount: null });
      if (list !== undefined) list.push(e);
      else { list = [e]; edgesBetween.set(key, list); }
    }
    if (pc.polygon >= 0) {
      const delta = forward ? 1 : -1, edge = edges[e];
      if (pc.polygon === 0) edge.c0 += delta;
      else if (pc.polygon === 1) edge.c1 += delta;
      else {
        let c = edge.extraCount;
        if (!c) { c = new Map(); edge.extraCount = c; }
        c.set(pc.polygon, (c.get(pc.polygon) ?? 0) + delta);
      }
    }
  };
  for (let i = 0; i < n; i++) {
    const pc = pieces[i], ci = cuts[i], m = ci.length;
    if (m === 2) {
      const p0 = ci[0], p1 = ci[1];
      let u0: number, u1: number;
      if (pc.seg.kind === 'line' && (pc.seg.b[0] !== pc.seg.a[0] || pc.seg.b[1] !== pc.seg.a[1])) {
        u0 = 0; u1 = 1;
      } else {
        u0 = Math.min(1, Math.max(0, paramOf(pc.seg, p0)));
        u1 = Math.min(1, Math.max(0, paramOf(pc.seg, p1)));
      }
      const v0 = vid(p0), v1 = vid(p1);
      if (v0 !== v1) {
        if (u0 <= u1) { if (u1 - u0 > 0) addSubEdge(pc, u0, v0, u1, v1); }
        else { if (u0 - u1 > 0) addSubEdge(pc, u1, v1, u0, v0); }
      }
      continue;
    }
    const params = new Array<{ u: number; v: number }>(m);
    for (let k = 0; k < m; k++) {
      const p = ci[k];
      params[k] = { u: Math.min(1, Math.max(0, paramOf(pc.seg, p))), v: vid(p) };
    }
    params.sort((x, y) => x.u - y.u);
    let prevU = params[0].u, prevV = params[0].v;
    for (let k = 1; k < m; k++) {
      const st = params[k];
      if (st.v === prevV) continue;
      if (st.u - prevU > 0) addSubEdge(pc, prevU, prevV, st.u, st.v);
      prevU = st.u; prevV = st.v;
    }
  }
  if (joinEnds) joinLooseEnds(points, edges, eps, audit);
  // Half-edges ordered by leaving tangent, then curvature (the more leftward-curving one later).
  const edgeCount = edges.length, halfCount = edgeCount * 2;
  const half = new Array<Half>(halfCount);
  const halfAngle = new Float64Array(halfCount);
  const halfCurv = new Float64Array(halfCount);
  const outgoing: number[][] = new Array(points.length);
  for (let i = 0; i < points.length; i++) outgoing[i] = [];
  for (let i = 0; i < edgeCount; i++) {
    const e = edges[i], u = e.u, v = e.v, h0 = 2 * i, h1 = h0 + 1;
    half[h0] = { from: u, to: v, edge: i, twin: h1, next: -1, face: -1 };
    half[h1] = { from: v, to: u, edge: i, twin: h0, next: -1, face: -1 };
    outgoing[u].push(h0);
    outgoing[v].push(h1);
    const s = e.seg;
    if (s.kind === 'line') {
      const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1];
      let a0 = Math.atan2(dy, dx); if (a0 <= -Math.PI + 1e-12) a0 += TWO_PI;
      let a1 = Math.atan2(-dy, -dx); if (a1 <= -Math.PI + 1e-12) a1 += TWO_PI;
      halfAngle[h0] = a0; halfCurv[h0] = 0;
      halfAngle[h1] = a1; halfCurv[h1] = 0;
    } else if (s.kind === 'arc') {
      const t0 = s.t0, dir0 = Math.sign(s.sweep);
      let a0 = Math.atan2(Math.cos(t0) * dir0, -Math.sin(t0) * dir0); if (a0 <= -Math.PI + 1e-12) a0 += TWO_PI;
      halfAngle[h0] = a0; halfCurv[h0] = dir0 / s.r;
      const t1 = t0 + s.sweep, dir1 = -dir0;
      let a1 = Math.atan2(Math.cos(t1) * dir1, -Math.sin(t1) * dir1); if (a1 <= -Math.PI + 1e-12) a1 += TWO_PI;
      halfAngle[h1] = a1; halfCurv[h1] = dir1 / s.r;
    } else if (s.nurbs) {
      // Analytic 1st and 2nd derivatives for NURBS curve segments (#1543).
      const dt = s.t1 - s.t0;
      const d0 = evaluateNurbs2D2(s.nurbs, s.t0);
      const vx0 = d0.d1[0] * dt, vy0 = d0.d1[1] * dt;
      const sp0 = Math.hypot(vx0, vy0);
      if (sp0 > 1e-12) {
        const ax0 = d0.d2[0] * dt * dt, ay0 = d0.d2[1] * dt * dt;
        let a0 = Math.atan2(vy0, vx0); if (a0 <= -Math.PI + 1e-12) a0 += TWO_PI;
        halfAngle[h0] = a0; halfCurv[h0] = (vx0 * ay0 - vy0 * ax0) / (sp0 * sp0 * sp0);
      } else {
        const d = 1e-4;
        const p0 = segAt(s, 0), p1 = segAt(s, d), p2 = segAt(s, 2 * d);
        const vx = (p1[0] - p0[0]) / d, vy = (p1[1] - p0[1]) / d;
        const ax = (p2[0] - 2 * p1[0] + p0[0]) / (d * d), ay = (p2[1] - 2 * p1[1] + p0[1]) / (d * d);
        let a0 = Math.atan2(vy, vx); if (a0 <= -Math.PI + 1e-12) a0 += TWO_PI;
        halfAngle[h0] = a0; halfCurv[h0] = (vx * ay - vy * ax) / Math.hypot(vx, vy) ** 3;
      }
      const d1 = evaluateNurbs2D2(s.nurbs, s.t1);
      const vx1 = -d1.d1[0] * dt, vy1 = -d1.d1[1] * dt;
      const sp1 = Math.hypot(vx1, vy1);
      if (sp1 > 1e-12) {
        const ax1 = d1.d2[0] * dt * dt, ay1 = d1.d2[1] * dt * dt;
        let a1 = Math.atan2(vy1, vx1); if (a1 <= -Math.PI + 1e-12) a1 += TWO_PI;
        halfAngle[h1] = a1; halfCurv[h1] = (vx1 * ay1 - vy1 * ax1) / (sp1 * sp1 * sp1);
      } else {
        const d = 1e-4, sr = segReverse(s);
        const p0 = segAt(sr, 0), p1 = segAt(sr, d), p2 = segAt(sr, 2 * d);
        const vx = (p1[0] - p0[0]) / d, vy = (p1[1] - p0[1]) / d;
        const ax = (p2[0] - 2 * p1[0] + p0[0]) / (d * d), ay = (p2[1] - 2 * p1[1] + p0[1]) / (d * d);
        let a1 = Math.atan2(vy, vx); if (a1 <= -Math.PI + 1e-12) a1 += TWO_PI;
        halfAngle[h1] = a1; halfCurv[h1] = (vx * ay - vy * ax) / Math.hypot(vx, vy) ** 3;
      }
    } else {
      const d = 1e-4;
      let p0 = segAt(s, 0), p1 = segAt(s, d), p2 = segAt(s, 2 * d);
      let vx = (p1[0] - p0[0]) / d, vy = (p1[1] - p0[1]) / d;
      let ax = (p2[0] - 2 * p1[0] + p0[0]) / (d * d), ay = (p2[1] - 2 * p1[1] + p0[1]) / (d * d);
      let a0 = Math.atan2(vy, vx); if (a0 <= -Math.PI + 1e-12) a0 += TWO_PI;
      halfAngle[h0] = a0; halfCurv[h0] = (vx * ay - vy * ax) / Math.hypot(vx, vy) ** 3;
      const sr = segReverse(s);
      p0 = segAt(sr, 0); p1 = segAt(sr, d); p2 = segAt(sr, 2 * d);
      vx = (p1[0] - p0[0]) / d; vy = (p1[1] - p0[1]) / d;
      ax = (p2[0] - 2 * p1[0] + p0[0]) / (d * d); ay = (p2[1] - 2 * p1[1] + p0[1]) / (d * d);
      let a1 = Math.atan2(vy, vx); if (a1 <= -Math.PI + 1e-12) a1 += TWO_PI;
      halfAngle[h1] = a1; halfCurv[h1] = (vx * ay - vy * ax) / Math.hypot(vx, vy) ** 3;
    }
  }
  // (Leaving along one tangent to within the data's rounding — a fillet's arc and the line it is tangent to, their
  // shared vertex moved by the vertex tolerance, the arc's tangent then off the line's by eps / r — they are ordered as
  // they lie a little way out, at δ = 10³ eps: by the chord's direction there, angle + κ δ / 2. R10.B, D99.)
  // (Angles are read from the middle of the widest gap between a vertex's directions, not from −π: a direction along
  // −x off by rounding to either side of ±π would otherwise jump to the other end of the order.)
  const delta = 1e3 * eps, rel = new Float64Array(halfCount), segLeaving = (h: number) => half[h].from === edges[half[h].edge].u ? edges[half[h].edge].seg : segReverse(edges[half[h].edge].seg);
  const scratchAngles: number[] = [];
  for (let oi = 0; oi < outgoing.length; oi++) {
    const list = outgoing[oi], len = list.length;
    if (len <= 1) continue;
    if (len === 2) {
      const h0 = list[0], h1 = list[1], a0 = halfAngle[h0], a1 = halfAngle[h1];
      const loA = a0 <= a1 ? a0 : a1, hiA = a0 <= a1 ? a1 : a0;
      const g0 = hiA - loA, g1 = loA + TWO_PI - hiA;
      const from = g1 > g0 ? hiA + g1 / 2 : loA + g0 / 2;
      const r0 = ((a0 - from) % TWO_PI + TWO_PI) % TWO_PI;
      const r1 = ((a1 - from) % TWO_PI + TWO_PI) % TWO_PI;
      const d = r0 - r1;
      const cmp = Math.abs(d) > 1e-4 ? d : tangentOrder(segLeaving(h0), segLeaving(h1), r0, r1, from, d, halfCurv[h0], halfCurv[h1], delta);
      if (cmp > 0) { list[0] = h1; list[1] = h0; }
      continue;
    }
    scratchAngles.length = len;
    for (let i = 0; i < len; i++) scratchAngles[i] = halfAngle[list[i]];
    scratchAngles.sort((x, y) => x - y);
    let from = -Math.PI, gap = -1;
    for (let i = 0; i < len; i++) { const g = (i + 1 < len ? scratchAngles[i + 1] : scratchAngles[0] + TWO_PI) - scratchAngles[i]; if (g > gap) { gap = g; from = scratchAngles[i] + g / 2; } }
    const origin = from;
    for (let i = 0; i < len; i++) { const h = list[i]; rel[h] = ((halfAngle[h] - origin) % TWO_PI + TWO_PI) % TWO_PI; }
    list.sort((x, y) => { const d = rel[x] - rel[y]; return Math.abs(d) > 1e-4 ? d : tangentOrder(segLeaving(x), segLeaving(y), rel[x], rel[y], origin, d, halfCurv[x], halfCurv[y], delta); });
  }
  const pos = new Int32Array(halfCount);
  for (let i = 0; i < outgoing.length; i++) {
    const list = outgoing[i];
    for (let k = 0; k < list.length; k++) pos[list[k]] = k;
  }
  for (let i = 0; i < halfCount; i++) { const h = half[i], list = outgoing[h.to], k = pos[h.twin]; h.next = list[(k - 1 + list.length) % list.length]; }
  const cycles: number[][] = [];
  for (let i = 0; i < halfCount; i++) {
    if (half[i].face >= 0) continue;
    const c: number[] = [];
    let g = i;
    do { half[g].face = cycles.length; c.push(g); g = half[g].next; } while (g !== i && c.length <= halfCount);
    cycles.push(c);
  }
  const segOfHalf = (h: number) => half[h].from === edges[half[h].edge].u ? edges[half[h].edge].seg : segReverse(edges[half[h].edge].seg);
  return { points, edges, half, cycles, segOfHalf, eps };
}

/**
 * Two half-edges leaving one vertex along one tangent (to 1e-4): ordered by their chords to the points a quarter of the
 * shorter one's length out along each — they do not cross before their next vertices (a crossing is a vertex), so the
 * chords keep their order; a curve touching a line to second order (a G2 fillet's section at a planar face, R10.5b)
 * agrees with it in angle and curvature both. Where the chords also agree (a copy), by angle + κδ/2.
 */
function tangentOrder(a: CurveSegment2, b: CurveSegment2, relA: number, relB: number, from: number, d: number, ka: number, kb: number, delta: number): number {
  const L = 0.25 * Math.min(segLength(a), segLength(b)), p0 = segAt(a, 0), pa = pointAlong(a, L), pb = pointAlong(b, L);
  const ang = (q: XY) => ((Math.atan2(q[1] - p0[1], q[0] - p0[0]) - from) % TWO_PI + TWO_PI) % TWO_PI;
  // (The chords' angles read about the same origin as the tangents: near ±π a chord off by rounding would wrap.)
  const fix = (x: number, ref: number) => x - ref > Math.PI ? x - TWO_PI : ref - x > Math.PI ? x + TWO_PI : x;
  const c = fix(ang(pa), relA) - fix(ang(pb), relB);
  if (Math.abs(c) > 1e-12) return c;
  const k = d + (ka - kb) * delta / 2;
  return Math.abs(k) > 1e-15 ? k : ka - kb;
}
/** A segment's length by 64 chords. */
function segLength(g: CurveSegment2): number { let l = 0, p = segAt(g, 0); for (let i = 1; i <= 64; i++) { const q = segAt(g, i / 64); l += Math.hypot(q[0] - p[0], q[1] - p[1]); p = q; } return l; }
/** The point L along a segment from its start (by 64 chords, linearly between them). */
function pointAlong(g: CurveSegment2, L: number): XY {
  let acc = 0, p = segAt(g, 0);
  for (let i = 1; i <= 64; i++) { const q = segAt(g, i / 64), d = Math.hypot(q[0] - p[0], q[1] - p[1]); if (acc + d >= L && d > 0) { const t = (L - acc) / d; return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; } acc += d; p = q; }
  return p;
}

/** Every vertex of the arrangement of the rings (crossings, tangencies, touches, ring vertices). */
export function curveArrangementVertices(rings: readonly (readonly CurveSegment2[])[], tolerance?: number): XY[] {
  return rings.length ? arrange(rings.map(ring => ({ polygon: 0, ring })), tolerance).points : [];
}

const BVH2_LEAF_SIZE = 8;
const BVH2_STACK = new Int32Array(128);

interface CycleBvh2D {
  readonly order: Int32Array;
  readonly nodeBox: Float64Array;
  readonly nodeMinRank: Int32Array;
  readonly nodeLeft: Int32Array;
  readonly nodeRight: Int32Array;
}

/**
 * Flat 2D bounding-volume hierarchy over `m` boxes ordered by ascending rank `0..m-1`.
 * Each internal/leaf node tracks `minRank`, so point queries visit lowest-rank subtrees first
 * and prune any branch whose `minRank >= bestRank` — guaranteeing the exact same minimum-rank
 * match as an ascending linear scan in O(log M) time.
 */
function buildCycleBvh2D(boxes: Float64Array, m: number): CycleBvh2D {
  const order = new Int32Array(m);
  for (let i = 0; i < m; i++) order[i] = i;
  const maxNodes = Math.max(1, 2 * m);
  const nodeBox = new Float64Array(4 * maxNodes);
  const nodeMinRank = new Int32Array(maxNodes);
  const nodeLeft = new Int32Array(maxNodes);
  const nodeRight = new Int32Array(maxNodes);
  let nodeCount = 0;

  const build = (start: number, end: number): number => {
    const ni = nodeCount++;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    let cx0 = Infinity, cy0 = Infinity, cx1 = -Infinity, cy1 = -Infinity;
    let minRank = 0x7fffffff;
    for (let i = start; i < end; i++) {
      const idx = order[i], b = idx * 4;
      const bx0 = boxes[b], by0 = boxes[b + 1], bx1 = boxes[b + 2], by1 = boxes[b + 3];
      if (bx0 < x0) x0 = bx0;
      if (by0 < y0) y0 = by0;
      if (bx1 > x1) x1 = bx1;
      if (by1 > y1) y1 = by1;
      const cx = (bx0 + bx1) * 0.5, cy = (by0 + by1) * 0.5;
      if (cx < cx0) cx0 = cx;
      if (cx > cx1) cx1 = cx;
      if (cy < cy0) cy0 = cy;
      if (cy > cy1) cy1 = cy;
      if (idx < minRank) minRank = idx;
    }
    const nb = ni * 4;
    nodeBox[nb] = x0; nodeBox[nb + 1] = y0; nodeBox[nb + 2] = x1; nodeBox[nb + 3] = y1;
    nodeMinRank[ni] = minRank;
    if (end - start <= BVH2_LEAF_SIZE) {
      nodeLeft[ni] = -(start + 1);
      nodeRight[ni] = end;
      return ni;
    }
    const useX = (cx1 - cx0) >= (cy1 - cy0);
    const split = useX ? (cx0 + cx1) * 0.5 : (cy0 + cy1) * 0.5;
    let lo = start, hi = end - 1;
    while (lo <= hi) {
      const b = order[lo] * 4;
      const c = useX ? (boxes[b] + boxes[b + 2]) * 0.5 : (boxes[b + 1] + boxes[b + 3]) * 0.5;
      if (c < split) { lo++; }
      else { const tmp = order[lo]; order[lo] = order[hi]; order[hi] = tmp; hi--; }
    }
    const mid = (lo > start && lo < end) ? lo : (start + end) >> 1;
    const left = build(start, mid);
    const right = build(mid, end);
    nodeLeft[ni] = left;
    nodeRight[ni] = right;
    return ni;
  };
  build(0, m);
  return { order, nodeBox, nodeMinRank, nodeLeft, nodeRight };
}

function regions(arr: ReturnType<typeof arrange>, polygonCount: number) {
  const { points, edges, half, cycles, segOfHalf } = arr;
  // Each edge's signed area is computed once; the reverse half-edge contributes its exact negation.
  const edgeArea = new Float64Array(edges.length);
  for (let i = 0; i < edges.length; i++) edgeArea[i] = segArea(edges[i].seg);
  const areas = new Array<number>(cycles.length);
  for (let i = 0; i < cycles.length; i++) {
    const c = cycles[i];
    let a = 0;
    for (let j = 0; j < c.length; j++) {
      const hh = half[c[j]], e = hh.edge;
      a += hh.from === edges[e].u ? edgeArea[e] : -edgeArea[e];
    }
    areas[i] = a;
  }
  const root = new Int32Array(points.length);
  for (let i = 0; i < points.length; i++) root[i] = i;
  const find = (v: number): number => { while (root[v] !== v) v = root[v] = root[root[v]]; return v; };
  for (let i = 0; i < edges.length; i++) root[find(edges[i].u)] = find(edges[i].v);
  const cycleComp = new Int32Array(cycles.length);
  const posCycles: number[] = [];
  let hasNeg = false;
  for (let i = 0; i < cycles.length; i++) {
    cycleComp[i] = find(half[cycles[i][0]].from);
    if (areas[i] > 0) posCycles.push(i);
    else hasNeg = true;
  }
  const faceOfCycle = new Array<number>(cycles.length);
  if (hasNeg) {
    // Ascending area order (stable on ties) returns the smallest enclosing positive cycle on first hit.
    posCycles.sort((a, b) => areas[a] - areas[b]);
    const posBoxes = new Array<readonly [number, number, number, number] | undefined>(cycles.length);
    const posPolys = new Array<{ poly: XY[]; box: readonly [number, number, number, number] } | undefined>(cycles.length);
    const boxOfPos = (k: number): readonly [number, number, number, number] => {
      let cb = posBoxes[k];
      if (!cb) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        const ck = cycles[k];
        for (let j = 0; j < ck.length; j++) {
          boxInto(edges[half[ck[j]].edge].seg, boxS);
          if (boxS[0] < x0) x0 = boxS[0];
          if (boxS[1] < y0) y0 = boxS[1];
          if (boxS[2] > x1) x1 = boxS[2];
          if (boxS[3] > y1) y1 = boxS[3];
        }
        cb = [x0, y0, x1, y1];
        posBoxes[k] = cb;
      }
      return cb;
    };
    if (posCycles.length >= 16) {
      const m = posCycles.length;
      const flatBoxes = new Float64Array(4 * m);
      for (let pi = 0; pi < m; pi++) {
        const cb = boxOfPos(posCycles[pi]), b = pi * 4;
        flatBoxes[b] = cb[0] - 1e-12 * (1 + Math.abs(cb[0]));
        flatBoxes[b + 1] = cb[1];
        flatBoxes[b + 2] = cb[2] + 1e-12 * (1 + Math.abs(cb[2]));
        flatBoxes[b + 3] = cb[3];
      }
      const bvh = buildCycleBvh2D(flatBoxes, m);
      const { order, nodeBox, nodeMinRank, nodeLeft, nodeRight } = bvh;
      for (let i = 0; i < cycles.length; i++) {
        if (areas[i] > 0) { faceOfCycle[i] = i; continue; }
        const p = points[half[cycles[i][0]].from], px = p[0], py = p[1], mine = cycleComp[i];
        let bestRank = m, best = -1;
        let sp = 1;
        BVH2_STACK[0] = 0;
        while (sp > 0) {
          const ni = BVH2_STACK[--sp];
          if (nodeMinRank[ni] >= bestRank) continue;
          const nb = ni * 4;
          if (py < nodeBox[nb + 1] || py >= nodeBox[nb + 3] || px < nodeBox[nb] || px > nodeBox[nb + 2]) continue;
          const left = nodeLeft[ni];
          if (left < 0) {
            const start = -left - 1, end = nodeRight[ni];
            for (let oi = start; oi < end; oi++) {
              const rank = order[oi];
              if (rank >= bestRank) continue;
              const k = posCycles[rank];
              if (cycleComp[k] === mine) continue;
              const fb = rank * 4;
              if (py < flatBoxes[fb + 1] || py >= flatBoxes[fb + 3] || px < flatBoxes[fb] || px > flatBoxes[fb + 2]) continue;
              let polyEntry = posPolys[k];
              if (!polyEntry) {
                const poly = sampleRing(cycles[k].map(segOfHalf));
                polyEntry = { poly, box: polyBox(poly) };
                posPolys[k] = polyEntry;
              }
              if (!pointOutsidePolyBox(p, polyEntry.box) && pointInPolygon(p, polyEntry.poly)) {
                bestRank = rank;
                best = k;
              }
            }
          } else {
            const right = nodeRight[ni];
            if (nodeMinRank[left] <= nodeMinRank[right]) {
              BVH2_STACK[sp++] = right;
              BVH2_STACK[sp++] = left;
            } else {
              BVH2_STACK[sp++] = left;
              BVH2_STACK[sp++] = right;
            }
          }
        }
        faceOfCycle[i] = best;
      }
    } else {
      for (let i = 0; i < cycles.length; i++) {
        if (areas[i] > 0) { faceOfCycle[i] = i; continue; }
        const p = points[half[cycles[i][0]].from], mine = cycleComp[i];
        let best = -1;
        for (let pi = 0; pi < posCycles.length; pi++) {
          const k = posCycles[pi];
          if (cycleComp[k] === mine) continue;
          const cb = boxOfPos(k);
          if (pointOutsidePolyBox(p, cb)) continue;
          let sp = posPolys[k];
          if (!sp) {
            const poly = sampleRing(cycles[k].map(segOfHalf));
            sp = { poly, box: polyBox(poly) };
            posPolys[k] = sp;
          }
          if (!pointOutsidePolyBox(p, sp.box) && pointInPolygon(p, sp.poly)) { best = k; break; }
        }
        faceOfCycle[i] = best;
      }
    }
  } else {
    for (let i = 0; i < cycles.length; i++) faceOfCycle[i] = i;
  }
  const faceOfHalf = new Array<number>(half.length);
  const halvesOf = new Map<number, number[]>();
  for (let h = 0; h < half.length; h++) {
    const f = faceOfCycle[half[h].face];
    faceOfHalf[h] = f;
    let list = halvesOf.get(f);
    if (!list) { list = []; halvesOf.set(f, list); }
    list.push(h);
  }
  const winding = new Map<number, number[]>([[-1, Array(polygonCount).fill(0)]]);
  const queue = [-1];
  for (let qi = 0; qi < queue.length; qi++) {
    const f = queue[qi], w = winding.get(f)!;
    const list = halvesOf.get(f);
    if (!list) continue;
    for (let hi = 0; hi < list.length; hi++) {
      const h = list[hi];
      const other = faceOfHalf[half[h].twin];
      if (winding.has(other)) continue;
      const e = edges[half[h].edge], sign = half[h].from === e.u ? 1 : -1;
      let nextW: number[];
      if (polygonCount === 1) {
        nextW = [w[0] - e.c0 * sign];
      } else if (polygonCount === 2) {
        nextW = [w[0] - e.c0 * sign, w[1] - e.c1 * sign];
      } else {
        nextW = new Array<number>(polygonCount);
        nextW[0] = w[0] - e.c0 * sign;
        nextW[1] = w[1] - e.c1 * sign;
        const ec = e.extraCount;
        for (let p = 2; p < polygonCount; p++) nextW[p] = w[p] - (ec?.get(p) ?? 0) * sign;
      }
      winding.set(other, nextW);
      queue.push(other);
    }
  }
  return { faceOfHalf, winding, faceOfCycle, areas };
}

/** Merges consecutive pieces of one line or one circle (same direction). */
function simplify(ring: CurveSegment2[], eps: number): CurveSegment2[] {
  const sameCarrier = (s: CurveSegment2, t: CurveSegment2) => {
    if (s.tag !== t.tag) return false;
    if (s.kind === 'line' && t.kind === 'line') { const d1 = [s.b[0] - s.a[0], s.b[1] - s.a[1]], d2 = [t.b[0] - t.a[0], t.b[1] - t.a[1]]; return Math.abs(d1[0] * d2[1] - d1[1] * d2[0]) <= 1e-12 * Math.hypot(...d1) * Math.hypot(...d2) && d1[0] * d2[0] + d1[1] * d2[1] > 0; }
    if (s.kind === 'arc' && t.kind === 'arc') return Math.hypot(s.c[0] - t.c[0], s.c[1] - t.c[1]) <= eps && Math.abs(s.r - t.r) <= eps && Math.sign(s.sweep) === Math.sign(t.sweep);
    if (s.kind === 'curve' && t.kind === 'curve') return s.f === t.f && s.t1 === t.t0 && Math.sign(s.t1 - s.t0) === Math.sign(t.t1 - t.t0);
    return false;
  };
  const out = [...ring];
  for (let changed = true; changed && out.length > 1;) {
    changed = false;
    for (let i = 0; i < out.length && out.length > 1; i++) {
      const s = out[i], t = out[(i + 1) % out.length];
      if (!sameCarrier(s, t)) continue;
      const merged: CurveSegment2 = s.kind === 'line' ? { ...s, b: (t as typeof s).b } : s.kind === 'curve' ? { ...s, t1: (t as typeof s).t1 } : { ...s, sweep: s.sweep + (t as typeof s).sweep };
      if (merged.kind === 'arc' && Math.abs(merged.sweep) > Math.PI + 1e-12) continue; // arcs stay within half a turn
      if (merged.kind === 'curve' && halves(merged).length > 1) continue; // no closed single pieces
      out.splice(i, 1, merged); out.splice((i + 1) % (out.length), 1); changed = true; break;
    }
  }
  return out;
}

/**
 * Boolean of two sets of closed rings (material left). Regions come back as outer + holes. `joinEnds`: rings closed to
 * within 10 tolerances, as `curveFaceRegions` leaves them where it joined a cut's loose end (`joinLooseEnds`), are
 * closed there.
 */
export function booleanCurveRegions(a: readonly (readonly CurveSegment2[])[], b: readonly (readonly CurveSegment2[])[], operation: CurveBooleanOperation, tolerance?: number, joinEnds = false): CurveRegion2[] {
  const rings = [...a.map(ring => ({ polygon: 0, ring })), ...b.map(ring => ({ polygon: 1, ring }))];
  if (!rings.length) return [];
  const arr = arrange(rings, tolerance, joinEnds), { faceOfHalf, winding } = regions(arr, 2), { half, cycles, segOfHalf, eps } = arr;
  const pick = (w: number[]) => { const x = w[0] !== 0, y = w[1] !== 0; return operation === 'union' ? x || y : operation === 'intersection' ? x && y : operation === 'difference' ? x && !y : x !== y; };
  const selected = new Uint8Array(cycles.length);
  for (const [f, w] of winding) if (f >= 0 && pick(w)) selected[f] = 1;
  const boundary = (h: number) => {
    const f = faceOfHalf[h];
    if (f < 0 || !selected[f]) return false;
    const tf = faceOfHalf[half[h].twin];
    return tf < 0 || !selected[tf];
  };
  const used = new Uint8Array(half.length), traced: CurveSegment2[][] = [];
  for (let h = 0; h < half.length; h++) {
    if (!boundary(h) || used[h]) continue;
    const ring: CurveSegment2[] = []; let g = h;
    do { used[g] = 1; ring.push(segOfHalf(g)); let n = half[g].next; while (!boundary(n)) n = half[half[n].twin].next; g = n; } while (g !== h && ring.length <= half.length);
    traced.push(simplify(ring, eps));
  }
  type OuterEntry = {
    outer: CurveSegment2[];
    area: number;
    holes: CurveSegment2[][];
    rbox?: readonly [number, number, number, number];
    sampled?: { poly: XY[]; box: readonly [number, number, number, number] };
  };
  const outers: OuterEntry[] = [];
  const holes: CurveSegment2[][] = [];
  for (let i = 0; i < traced.length; i++) {
    const r = traced[i], ar = ringArea(r);
    if (ar > 0) outers.push({ outer: r, area: ar, holes: [] });
    else holes.push(r);
  }
  if (holes.length) {
    // Ascending area order (stable on ties) guarantees first enclosing outer is the minimum-area match.
    const outerOrder = outers.map((_, i) => i).sort((x, y) => outers[x].area - outers[y].area);
    const checkOuter = (k: number, mid: XY, p0: XY, hole: CurveSegment2[], getProbe: () => XY[]): boolean => {
      const o = outers[k];
      let sp = o.sampled;
      if (!sp) {
        const poly = sampleRing(o.outer);
        sp = { poly, box: polyBox(poly) };
        o.sampled = sp;
      }
      if (pointOutsidePolyBox(mid, sp.box) || !pointInPolygon(mid, sp.poly)) return false;
      // Fast path: p0 === sampleRing(hole)[0]; avoid sampling the full hole unless p0 misses.
      if (!pointOutsidePolyBox(p0, sp.box) && pointInPolygon(p0, sp.poly)) return true;
      const probe = getProbe();
      for (let pi = 0; pi < probe.length; pi++) {
        const p = probe[pi];
        if (!pointOutsidePolyBox(p, sp.box) && pointInPolygon(p, sp.poly)) return true;
      }
      return false;
    };
    if (outerOrder.length >= 16 && holes.length >= 16) {
      const m = outerOrder.length;
      const flatBoxes = new Float64Array(4 * m);
      for (let oi = 0; oi < m; oi++) {
        const o = outers[outerOrder[oi]];
        const rb = o.rbox ?? (o.rbox = ringBox(o.outer));
        const b = oi * 4;
        flatBoxes[b] = rb[0] - 1e-12 * (1 + Math.abs(rb[0]));
        flatBoxes[b + 1] = rb[1];
        flatBoxes[b + 2] = rb[2] + 1e-12 * (1 + Math.abs(rb[2]));
        flatBoxes[b + 3] = rb[3];
      }
      const bvh = buildCycleBvh2D(flatBoxes, m);
      const { order, nodeBox, nodeMinRank, nodeLeft, nodeRight } = bvh;
      for (let hi = 0; hi < holes.length; hi++) {
        const hole = holes[hi];
        const mid = segAt(hole[0], 0.5), px = mid[0], py = mid[1], p0 = segStart(hole[0]);
        let probe: XY[] | null = null;
        const getProbe = () => probe ?? (probe = sampleRing(hole));
        let bestRank = m, best = -1, sp = 1;
        BVH2_STACK[0] = 0;
        while (sp > 0) {
          const ni = BVH2_STACK[--sp];
          if (nodeMinRank[ni] >= bestRank) continue;
          const nb = ni * 4;
          if (py < nodeBox[nb + 1] || py >= nodeBox[nb + 3] || px < nodeBox[nb] || px > nodeBox[nb + 2]) continue;
          const left = nodeLeft[ni];
          if (left < 0) {
            const start = -left - 1, end = nodeRight[ni];
            for (let oi = start; oi < end; oi++) {
              const rank = order[oi];
              if (rank >= bestRank) continue;
              const fb = rank * 4;
              if (py < flatBoxes[fb + 1] || py >= flatBoxes[fb + 3] || px < flatBoxes[fb] || px > flatBoxes[fb + 2]) continue;
              const k = outerOrder[rank];
              if (checkOuter(k, mid, p0, hole, getProbe)) { bestRank = rank; best = k; }
            }
          } else {
            const right = nodeRight[ni];
            if (nodeMinRank[left] <= nodeMinRank[right]) {
              BVH2_STACK[sp++] = right;
              BVH2_STACK[sp++] = left;
            } else {
              BVH2_STACK[sp++] = left;
              BVH2_STACK[sp++] = right;
            }
          }
        }
        if (best < 0) throw curvedArrangementError('a result hole has no enclosing ring');
        outers[best].holes.push(hole);
      }
    } else {
      for (let hi = 0; hi < holes.length; hi++) {
        const hole = holes[hi];
        const mid = segAt(hole[0], 0.5), p0 = segStart(hole[0]);
        let probe: XY[] | null = null;
        const getProbe = () => probe ?? (probe = sampleRing(hole));
        let best = -1;
        for (let oi = 0; oi < outerOrder.length; oi++) {
          const k = outerOrder[oi], o = outers[k];
          const rb = o.rbox ?? (o.rbox = ringBox(o.outer));
          if (pointOutsidePolyBox(mid, rb)) continue;
          if (checkOuter(k, mid, p0, hole, getProbe)) { best = k; break; }
        }
        if (best < 0) throw curvedArrangementError('a result hole has no enclosing ring');
        outers[best].holes.push(hole);
      }
    }
  }
  return outers.map(o => ({ outer: o.outer, holes: o.holes }));
}

/**
 * Area moments of a region by Green's theorem: [∫dA, ∫x, ∫y, ∫x², ∫y², ∫xy]. Lines are integrated
 * exactly; arcs by Gauss–Legendre on pieces of at most 1/16 turn (error far below binary64 rounding).
 */
export function regionMoments(region: CurveRegion2): [number, number, number, number, number, number] {
  const m: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
  const add = (x: number, y: number, dx: number, dy: number, w: number) => {
    m[0] += w * (x * dy - y * dx) / 2; m[1] += w * x * x * dy / 2; m[2] -= w * y * y * dx / 2;
    m[3] += w * x * x * x * dy / 3; m[4] -= w * y * y * y * dx / 3; m[5] += w * x * x * y * dy / 2;
  };
  for (const ring of [region.outer, ...region.holes]) for (const s of ring) {
    if (s.kind === 'line') { const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1]; for (const [u, w] of GL8) add(s.a[0] + dx * u, s.a[1] + dy * u, dx, dy, w); continue; }
    if (s.kind === 'curve') { for (let k = 0; k < 16; k++) for (const [u, w] of GL8) { const x = (k + u) / 16, p = segAt(s, x), a = segAt(s, Math.max(0, x - 1e-6)), b = segAt(s, Math.min(1, x + 1e-6)), du = Math.min(1, x + 1e-6) - Math.max(0, x - 1e-6); add(p[0], p[1], (b[0] - a[0]) / du / 16, (b[1] - a[1]) / du / 16, w); } continue; }
    const pieces = Math.max(1, Math.ceil(Math.abs(s.sweep) / (Math.PI / 8)));
    for (let k = 0; k < pieces; k++) for (const [u, w] of GL8) {
      const t = s.t0 + s.sweep * (k + u) / pieces, dt = s.sweep / pieces;
      add(s.c[0] + s.r * Math.cos(t), s.c[1] + s.r * Math.sin(t), -s.r * Math.sin(t) * dt, s.r * Math.cos(t) * dt, w);
    }
  }
  return m;
}

/**
 * A region split by cut segments: the faces of the arrangement of its rings (polygon 0) and the cuts
 * (no winding) that lie inside it, each as outer ring + holes. Cuts outside the region are ignored.
 */
export function curveFaceRegions(rings: readonly (readonly CurveSegment2[])[], cuts: readonly CurveSegment2[], tolerance?: number): CurveRegion2[] {
  const arr = arrange([...rings.map(ring => ({ polygon: 0, ring })), ...cuts.map(c => ({ polygon: -1, ring: [c] }))], tolerance, true);
  const { winding, faceOfCycle, areas } = regions(arr, 1), { cycles, segOfHalf } = arr, out = new Map<number, CurveRegion2 & { holes: CurveSegment2[][] }>();
  cycles.forEach((c, i) => {
    const f = faceOfCycle[i]; if (f < 0 || !(winding.get(f)?.[0])) return;
    const ring = c.map(segOfHalf);
    if (areas[i] > 0 && f === i) out.set(f, { outer: ring, holes: [...(out.get(f)?.holes ?? [])] });
    else { const r = out.get(f) ?? { outer: [], holes: [] }; r.holes.push(ring); out.set(f, r); }
  });
  return [...out.values()].filter(r => r.outer.length);
}

/**
 * Policy-governed face-splitting arrangement (#8):
 * - Under `mode: 'refuse'`, any loose-end gap exceeding `eps` throws `TOLERANCE_GROWTH_REFUSED` instead of silently healing.
 * - Under `mode: 'grow-tolerance'`, records every loose-end tolerance jump (`D237`, `D255`, `D261`) into the returned `ToleranceLedger`.
 */
export function curveFaceRegionsAudited(
  rings: readonly (readonly CurveSegment2[])[],
  cuts: readonly CurveSegment2[],
  options: { readonly tolerance?: number; readonly mode?: TolerancePolicyMode; readonly ledger?: ToleranceLedger } = {},
): { readonly regions: CurveRegion2[]; readonly growthRecords: readonly ToleranceGrowthRecord[] } {
  const ledger = options.ledger ?? new ToleranceLedger();
  const mode = options.mode ?? 'grow-tolerance';
  const startCount = ledger.records.length;
  const arr = arrange(
    [...rings.map(ring => ({ polygon: 0, ring })), ...cuts.map(c => ({ polygon: -1, ring: [c] }))],
    options.tolerance,
    true,
    { mode, ledger },
  );
  const { winding, faceOfCycle, areas } = regions(arr, 1), { cycles, segOfHalf } = arr, out = new Map<number, CurveRegion2 & { holes: CurveSegment2[][] }>();
  cycles.forEach((c, i) => {
    const f = faceOfCycle[i]; if (f < 0 || !(winding.get(f)?.[0])) return;
    const ring = c.map(segOfHalf);
    if (areas[i] > 0 && f === i) out.set(f, { outer: ring, holes: [...(out.get(f)?.holes ?? [])] });
    else { const r = out.get(f) ?? { outer: [], holes: [] }; r.holes.push(ring); out.set(f, r); }
  });
  return {
    regions: [...out.values()].filter(r => r.outer.length),
    growthRecords: ledger.records.slice(startCount),
  };
}

/**
 * Extracts all minimal enclosed 2D elementary regions from an arbitrary set of intersecting open or
 * closed curve segments (lines, circular arcs, full circles, smooth curves) without requiring manual
 * trimming (#2173 Part 2).
 *
 * - Splits all pairwise intersections via the planar curve arrangement.
 * - Iteratively prunes dangling open spurs (degree < 2 vertices) and interior bridge edges.
 * - Preserves each segment's `tag` on every split boundary piece so downstream features keep
 *   persistent source-entity identity.
 */
export function extractMinimalCurveRegions(
  segments: readonly CurveSegment2[],
  tolerance?: number,
): CurveRegion2[] {
  if (segments.length === 0) return [];
  // Normalize full circles (|sweep| >= 2π) into two half-arcs so every piece has distinct endpoints.
  const normalized: CurveSegment2[] = [];
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (s.kind === 'line') {
      if (Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) <= 1e-12) continue;
      normalized.push(s);
    } else if (s.kind === 'arc') {
      if (!(s.r > 1e-12) || Math.abs(s.sweep) <= 1e-12) continue;
      if (Math.abs(s.sweep) >= TWO_PI - 1e-9) {
        const half = s.sweep >= 0 ? Math.PI : -Math.PI;
        normalized.push({ kind: 'arc', c: s.c, r: s.r, t0: s.t0, sweep: half, ...(s.tag !== undefined ? { tag: s.tag } : {}) });
        normalized.push({ kind: 'arc', c: s.c, r: s.r, t0: s.t0 + half, sweep: half, ...(s.tag !== undefined ? { tag: s.tag } : {}) });
      } else {
        normalized.push(s);
      }
    } else {
      normalized.push(s);
    }
  }
  if (normalized.length === 0) return [];

  let arr = arrange(normalized.map(s => ({ polygon: -1, ring: [s] })), tolerance, false);
  const edgeCount = arr.edges.length;
  if (edgeCount === 0) return [];

  // Iteratively prune dangling open spurs (vertices with incident degree < 2).
  const deg = new Int32Array(arr.points.length);
  const inc: number[][] = Array.from({ length: arr.points.length }, () => []);
  const alive = new Uint8Array(edgeCount);
  alive.fill(1);
  for (let i = 0; i < edgeCount; i++) {
    const e = arr.edges[i];
    if (e.u === e.v) {
      deg[e.u] += 2;
      inc[e.u].push(i);
    } else {
      deg[e.u]++;
      deg[e.v]++;
      inc[e.u].push(i);
      inc[e.v].push(i);
    }
  }
  const queue: number[] = [];
  for (let v = 0; v < deg.length; v++) {
    if (deg[v] === 1) queue.push(v);
  }
  let pruned = 0;
  for (let qi = 0; qi < queue.length; qi++) {
    const v = queue[qi];
    if (deg[v] !== 1) continue;
    const list = inc[v];
    for (let k = 0; k < list.length; k++) {
      const ei = list[k];
      if (!alive[ei]) continue;
      alive[ei] = 0;
      pruned++;
      const e = arr.edges[ei];
      const other = e.u === v ? e.v : e.u;
      deg[v]--;
      deg[other]--;
      if (deg[other] === 1) queue.push(other);
    }
  }
  if (pruned === edgeCount) return [];
  if (pruned > 0) {
    const surviving: CurveSegment2[] = [];
    for (let i = 0; i < edgeCount; i++) {
      if (alive[i]) surviving.push(arr.edges[i].seg);
    }
    arr = arrange(surviving.map(s => ({ polygon: -1, ring: [s] })), tolerance ?? arr.eps, false);
  }

  const { faceOfCycle, areas } = regions(arr, 0);
  const { cycles, half, segOfHalf, eps } = arr;
  const areaEps = Math.max(1e-10, eps * eps * 16);
  const out = new Map<number, { outer: CurveSegment2[]; holes: CurveSegment2[][] }>();

  for (let i = 0; i < cycles.length; i++) {
    const f = faceOfCycle[i];
    if (f < 0) continue;
    const rawCycle = cycles[i];
    const cleanCycle: number[] = [];
    for (let k = 0; k < rawCycle.length; k++) {
      const h = rawCycle[k];
      const twinFace = faceOfCycle[half[half[h].twin].face];
      if (twinFace === f) continue;
      cleanCycle.push(h);
    }
    if (cleanCycle.length === 0) continue;
    const ring = cleanCycle.map(segOfHalf);
    if (areas[i] > areaEps && f === i) {
      const existing = out.get(f);
      if (existing) existing.outer = ring;
      else out.set(f, { outer: ring, holes: [] });
    } else if (areas[i] < -areaEps) {
      const existing = out.get(f);
      if (existing) existing.holes.push(ring);
      else out.set(f, { outer: [], holes: [ring] });
    }
  }

  return [...out.values()].filter(r => r.outer.length > 0);
}

/**
 * Merges a selection of elementary `CurveRegion2` faces via exact 2D Boolean union, dissolving shared
 * interior dividing edges while retaining surviving outer boundary segment `tag`s (#2173 Part 2).
 */
export function mergeCurveRegions(
  regionList: readonly CurveRegion2[],
  tolerance?: number,
): CurveRegion2[] {
  if (regionList.length <= 1) return [...regionList];
  let acc: CurveRegion2[] = [regionList[0]];
  for (let i = 1; i < regionList.length; i++) {
    acc = booleanCurveRegions(acc.flatMap(regionRings), regionRings(regionList[i]), 'union', tolerance);
  }
  return acc;
}

/**
 * Horizontal-line crossings of a ring set at height y (half-open rule). A vertex shared by two
 * segments is read once (the previous segment's end), so both sides agree on which side of the
 * line it lies even when the two segments reach it through slightly different parameters.
 */
function crossingsAt(rings: readonly (readonly CurveSegment2[])[], y: number): number[] {
  const xs: number[] = [];
  const yAbove = y + 1e-12 * (1 + Math.abs(y));
  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri], len = ring.length;
    for (let si = 0; si < len; si++) {
      const g = ring[si], start = segEnd(ring[(si - 1 + len) % len]);
      if (g.kind === 'line') {
        const b = g.b, aAbove = start[1] > yAbove;
        if (aAbove !== b[1] > yAbove) xs.push(start[0] + (b[0] - start[0]) * (y - start[1]) / (b[1] - start[1]));
        continue;
      }
      // The segment as points at parameters, its first point replaced by the shared vertex.
      const us = g.kind === 'curve' ? DENSE_US : arcCuts(g);
      let dense: XY[] | null = null;
      if (g.kind === 'curve') {
        const ds = denseSamples(g);
        if ((yAbove < ds.minY && start[1] > yAbove) || (yAbove >= ds.maxY && start[1] <= yAbove)) continue;
        dense = ds.ps;
      }
      for (let k = 0; k + 1 < us.length; k++) {
        let lo = us[k], hi = us[k + 1]; const a = lo === 0 ? start : dense ? dense[k] : segAt(g, lo), b = hi === 0 ? start : dense ? dense[k + 1] : segAt(g, hi);
        const aAbove = a[1] > yAbove;
        if (aAbove === b[1] > yAbove) continue;
        if (g.kind === 'arc') {
          const cy = g.c[1], r = g.r, t0 = g.t0, sweep = g.sweep, dy = yAbove - cy;
          if (Math.abs(dy) <= r) {
            const dx = Math.sqrt(Math.max(0, r * r - dy * dy));
            xs.push(Math.cos(t0 + sweep * ((lo + hi) * 0.5)) >= 0 ? g.c[0] + dx : g.c[0] - dx);
          } else {
            for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if ((cy + r * Math.sin(t0 + sweep * m) > yAbove) === aAbove) lo = m; else hi = m; }
            xs.push(g.c[0] + r * Math.cos(t0 + sweep * ((lo + hi) / 2)));
          }
          continue;
        }
        let ya = a[1] - yAbove, yb = b[1] - yAbove, side = 0, xm = (a[0] + b[0]) * 0.5;
        for (let i = 0; i < 60; i++) {
          const spanU = hi - lo;
          if (spanU <= 1e-15 * (1 + Math.abs(lo))) break;
          let m = (lo + hi) * 0.5;
          const denom = yb - ya;
          if (denom !== 0 && Number.isFinite(denom)) {
            const sec = lo - ya * spanU / denom;
            if (sec > lo + 1e-15 * spanU && sec < hi - 1e-15 * spanU) m = sec;
          }
          const q = segAt(g, m), ym = q[1] - yAbove;
          xm = q[0];
          if (ym === 0) { lo = hi = m; break; }
          if ((q[1] > yAbove) === aAbove) {
            lo = m; ya = ym;
            if (side === -1) yb *= 0.5;
            side = -1;
          } else {
            hi = m; yb = ym;
            if (side === 1) ya *= 0.5;
            side = 1;
          }
        }
        xs.push(xm);
      }
    }
  }
  return xs;
}
/** An arc's parameters at its ends and where it turns in y (its top and bottom): y-monotone pieces (cached per arc). */
const arcCutCache = new WeakMap<Extract<CurveSegment2, { kind: 'arc' }>, readonly number[]>();
function arcCuts(g: Extract<CurveSegment2, { kind: 'arc' }>): readonly number[] {
  let cuts = arcCutCache.get(g);
  if (!cuts) {
    const list = [0, 1];
    for (const t of [Math.PI / 2, -Math.PI / 2]) { const u = paramOf(g, [g.c[0] + g.r * Math.cos(t), g.c[1] + g.r * Math.sin(t)]); if (u > 0 && u < 1) list.push(u); }
    list.sort((a, b) => a - b);
    cuts = list;
    arcCutCache.set(g, cuts);
  }
  return cuts;
}
/** Whether p is inside the region (boundary points: `boundary`, decided by tolerance). */
export function locateInRegion(p: XY, region: CurveRegion2, tolerance: number): 'in' | 'out' | 'boundary' {
  // (Only the rings whose box holds p, within the tolerance: any other is on no side of it that changes the answer — see
  // ringBox. A face with many holes is not every hole at every point.)
  const px = p[0], py = p[1];
  const tolPad = tolerance * (1 + 1e-9) + 1e-12 * (Math.abs(px) + Math.abs(py));
  const rings: (readonly CurveSegment2[])[] = [];
  if (!outsideBy(ringBox(region.outer), p, tolerance)) rings.push(region.outer);
  for (let i = 0; i < region.holes.length; i++) {
    const h = region.holes[i];
    if (!outsideBy(ringBox(h), p, tolerance)) rings.push(h);
  }
  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri];
    for (let gi = 0; gi < ring.length; gi++) {
      const g = ring[gi];
      if (g.kind === 'line') {
        const ax = g.a[0], bx = g.b[0];
        if ((ax > px + tolPad && bx > px + tolPad) || (ax < px - tolPad && bx < px - tolPad)) continue;
        const ay = g.a[1], by = g.b[1];
        if ((ay > py + tolPad && by > py + tolPad) || (ay < py - tolPad && by < py - tolPad)) continue;
      } else if (g.kind === 'arc') {
        const dx = px - g.c[0], dy = py - g.c[1], r = g.r;
        const pad = tolPad + 1e-12 * r, outer = r + pad;
        const d2 = dx * dx + dy * dy;
        if (d2 > outer * outer) continue;
        if (r > pad) { const inner = r - pad; if (d2 < inner * inner) continue; }
      } else if (surelyOff(g, p, tolerance)) {
        continue;
      }
      if (pointWithinSeg(g, p, tolerance)) return 'boundary';
    }
  }
  const xs = crossingsAt(rings, py);
  let right = 0;
  for (let i = 0; i < xs.length; i++) if (xs[i] > px) right++;
  return (right & 1) === 1 ? 'in' : 'out';
}
const INTERIOR_SCAN_FS: readonly number[] = [0.5, 0.3819660112501051, 0.6180339887498949, 0.2360679774997897, 0.7639320225002103, 0.1458980337503155, 0.8541019662496845, 0.0901699437494742, 0.9098300562505258];
/**
 * A point strictly inside a region: on a few horizontal lines through it, the exact crossings with
 * its lines and arcs (no sampling, so tangent cusps cannot fold the boundary), and the middle of the
 * widest inside interval.
 */
export function regionInteriorPoint(region: CurveRegion2): XY | null {
  const rings: readonly (readonly CurveSegment2[])[] = region.holes.length === 0 ? [region.outer] : [region.outer, ...region.holes];
  const ringCount = rings.length;
  let y0 = Infinity, y1 = -Infinity;
  for (let ri = 0; ri < ringCount; ri++) {
    const ring = rings[ri];
    for (let gi = 0; gi < ring.length; gi++) {
      const g = ring[gi];
      if (g.kind === 'line') {
        const ay = g.a[1], by = g.b[1];
        if (ay < y0) y0 = ay; if (ay > y1) y1 = ay;
        if (by < y0) y0 = by; if (by > y1) y1 = by;
      } else if (g.kind === 'curve') {
        const ps = polyline(g, CURVE_SAMPLES);
        for (let k = 0; k < ps.length; k++) { const yk = ps[k][1]; if (yk < y0) y0 = yk; if (yk > y1) y1 = yk; }
      } else {
        const cy = g.c[1], r = g.r, t0 = g.t0, t1 = t0 + g.sweep;
        const sy0 = cy + r * Math.sin(t0), sy1 = cy + r * Math.sin(t1);
        if (sy0 < y0) y0 = sy0; if (sy0 > y1) y1 = sy0;
        if (sy1 < y0) y0 = sy1; if (sy1 > y1) y1 = sy1;
        const uBot = paramOf(g, [g.c[0], cy - r]);
        if (uBot >= 0 && uBot <= 1) { if (cy - r < y0) y0 = cy - r; if (cy - r > y1) y1 = cy - r; }
        const uTop = paramOf(g, [g.c[0], cy + r]);
        if (uTop >= 0 && uTop <= 1) { if (cy + r < y0) y0 = cy + r; if (cy + r > y1) y1 = cy + r; }
      }
    }
  }
  // Candidates: the middles of the inside intervals on several lines; the one farthest from the boundary
  // wins (a line along an edge or through a vertex gives a candidate on the boundary, never chosen).
  const ringBoxesList = new Array<readonly [number, number, number, number]>(ringCount);
  for (let ri = 0; ri < ringCount; ri++) ringBoxesList[ri] = ringBox(rings[ri]);
  const activeRings: (readonly CurveSegment2[])[] = [];
  let best: XY | null = null, clearance = -1;
  for (let fi = 0; fi < INTERIOR_SCAN_FS.length; fi++) {
    const y = y0 + (y1 - y0) * INTERIOR_SCAN_FS[fi];
    const yAbove = y + 1e-12 * (1 + Math.abs(y));
    activeRings.length = 0;
    for (let ri = 0; ri < ringCount; ri++) {
      const rb = ringBoxesList[ri];
      if (yAbove >= rb[1] && yAbove < rb[3]) activeRings.push(rings[ri]);
    }
    const xs = crossingsAt(activeRings, y).sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const hw = (xs[k + 1] - xs[k]) * 0.5;
      // Only let a later scanline replace the current best if its clearance strictly exceeds
      // floating-point tie noise, so constant-width strips keep their canonical center scanline (0.5).
      const target = clearance < 0 ? clearance : clearance + 1e-9 * (1 + clearance);
      // The horizontal interval half-width bounds the true clearance from above (plus crossing tolerance slack).
      const bound = hw + (yAbove - y) + 1e-6 * (1 + Math.abs(y) + hw);
      if (bound <= target) continue;
      const px = (xs[k] + xs[k + 1]) * 0.5;
      let p: XY | null = null;
      // (A candidate no farther from the boundary than the best so far is dropped at once; a ring or segment
      // whose box/annulus is no nearer than the nearest bound so far is not measured.)
      let d = Infinity;
      let lim = bound;
      scan: for (let ri = 0; ri < ringCount; ri++) {
        const rb = ringBoxesList[ri];
        const rx = rb[0] > px ? rb[0] - px : px > rb[2] ? px - rb[2] : 0;
        const ry = rb[1] > y ? rb[1] - y : y > rb[3] ? y - rb[3] : 0;
        if (rx * rx + ry * ry >= lim * lim) continue;
        const ring = rings[ri];
        for (let gi = 0; gi < ring.length; gi++) {
          const g = ring[gi];
          let sd: number;
          if (g.kind === 'line') {
            const ax = g.a[0], bx = g.b[0];
            if ((ax > px + lim && bx > px + lim) || (ax < px - lim && bx < px - lim)) continue;
            const ay = g.a[1], by = g.b[1];
            if ((ay > y + lim && by > y + lim) || (ay < y - lim && by < y - lim)) continue;
            const dx = bx - ax, dy = by - ay;
            const u = Math.min(1, Math.max(0, ((px - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
            const ex = ax + dx * u - px, ey = ay + dy * u - y;
            if (Math.abs(ex) >= lim || Math.abs(ey) >= lim) continue;
            if (lim < 1e100 && ex * ex + ey * ey > lim * lim * 1.0000000001) continue;
            sd = Math.hypot(ex, ey);
          } else if (g.kind === 'arc') {
            const dx = px - g.c[0], dy = y - g.c[1], r = g.r;
            const outer = r + lim, d2 = dx * dx + dy * dy;
            if (d2 > outer * outer) continue;
            if (r > lim) { const inner = r - lim; if (d2 < inner * inner) continue; }
            if (p === null) p = [px, y];
            sd = segDistance(g, p);
          } else {
            const { lo, hi } = samples(g);
            const gx = lo[0] > px ? lo[0] - px : px > hi[0] ? px - hi[0] : 0;
            const gy = lo[1] > y ? lo[1] - y : y > hi[1] ? y - hi[1] : 0;
            if (gx * gx + gy * gy >= lim * lim) continue;
            if (p === null) p = [px, y];
            sd = segDistance(g, p);
          }
          if (sd < d) {
            d = sd;
            if (d <= target) break scan;
            if (d < lim) lim = d;
          }
        }
      }
      if (d > target) { clearance = d; best = p ?? [px, y]; }
    }
  }
  return best;
}
