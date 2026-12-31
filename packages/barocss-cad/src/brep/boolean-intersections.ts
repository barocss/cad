// Pairwise analytic surface intersection curves, boundary/pole extensions, and cut deduplication.
import { type Revolution, revolutionOf, patchMargin, patchMarginXYZ, profileCrossings } from '../nurbs/surfaces/surface-revolution.js';
import { isolatedSphereConeSeams } from './sphere-cone-seams.js';
import { type CurveSegment2, type CurveEval2, type XY, regionRings, segmentsApart, boxInto, intersectSegments, paramOf as paramOfCurve, locateInRegion, segAt as segAtAny } from './curved-arrangement.js';
import { type IntersectionChain, type Patch, intersectPatches, SurfaceIntersectionError, chainCurve, chainCurveHermiteData } from '../intersect/surface-intersection.js';
import { makeCurve } from '../core/math.js';
import { throwIfCancelled } from '../core/cancel.js';
import { booleanTolerancesFromBase, type BooleanTolerances } from '../numeric-policy.js';
import { add, scale, dot, sub, cross, unit, len, dist, addScaled, subScaled, dotSub, dist2, clamp, dir3, neg, lerp, unitCross, dot2, div3, lenSq, lineSeg2 } from '../core/vec3.js';
import type { Curve } from '../types.js';
import { minOf, maxOf } from '../core/extent.js';
import { type P3, type GFace, to2XYZInto, to2, TWO_PI, type Curve3, to3, type Cylinder, type Nurbs, type Plane, nurbsParam, to3Extended, type Surf } from './analytic-surface.js';
import { _to2P3, curve2, pointOf, inBox, offSurface, curve3Of, AT_QUARTERS, startOf, endOf, AT_FIFTHS, INNER_3, overlaps, AT_TENTHS, INNER_QUARTERS, exactly, onCurve, Refused, appendAll, intoWindow, part, ZERO3, INNER_TENTHS, marchedCurveMeta } from './boolean-geometry.js';

/**
 * The intervals of [lo, hi] (sampled at N + 1 points) where `margin` > 0 that lie between samples outside (margin < 0) and
 * inside no interval of `found`: at each sample outside where the margin peaks among its neighbours (one, at an end), its
 * maximum between them (golden section) and, when that is inside, the two crossings (bisection).
 */
const _patchMargins = new Float64Array(257);
function betweenSamples(margin: (t: number) => number, lo: number, hi: number, N: number, found: readonly [number, number][], precomputed?: Float64Array): [number, number][] {
  const out: [number, number][] = [];
  const step = (hi - lo) / N;
  let m: Float64Array;
  if (precomputed && precomputed.length >= N + 1) {
    m = precomputed;
  } else {
    m = N <= 256 ? _patchMargins : new Float64Array(N + 1);
    for (let i = 0; i <= N; i++) m[i] = margin(lo + step * i);
  }
  const stopTol = 1e-13 * Math.max(1, hi - lo);
  const biTol = 1e-14 * Math.max(1, hi - lo);
  for (let i = 0; i <= N; i++) {
    // (At an end the bracket is the one chord beside it.)
    const p = i > 0 ? i - 1 : 0, q = i < N ? i + 1 : N;
    const mi = m[i];
    if (!(mi < 0 && m[p] < 0 && m[q] < 0 && mi >= m[p] && mi >= m[q])) continue;
    let a = lo + step * p, b = lo + step * q;
    let overlap = false;
    for (let fi = 0; fi < found.length; fi++) { if (found[fi][0] < b && found[fi][1] > a) { overlap = true; break; } }
    if (overlap) continue;
    let c = b - (b - a) * 0.6180339887498949, d = a + (b - a) * 0.6180339887498949;
    let mc = margin(c), md = margin(d);
    let top = 0, topM = -1;
    if (mc > 0) { top = c; topM = mc; }
    else if (md > 0) { top = d; topM = md; }
    else {
      for (let k = 0; k < 64 && b - a > stopTol; k++) {
        if (mc > md) {
          b = d; d = c; md = mc;
          c = b - (b - a) * 0.6180339887498949;
          mc = margin(c);
          if (mc > 0) { top = c; topM = mc; break; }
        } else {
          a = c; c = d; mc = md;
          d = a + (b - a) * 0.6180339887498949;
          md = margin(d);
          if (md > 0) { top = d; topM = md; break; }
        }
      }
      if (!(topM > 0)) { top = (a + b) * 0.5; topM = margin(top); }
    }
    if (!(topM > 0)) continue;
    let l0 = lo + step * p, l1 = top, r0 = top, r1 = lo + step * q;
    for (let k = 0; k < 60 && (l1 - l0 > biTol || r1 - r0 > biTol); k++) {
      if (l1 - l0 > biTol) { const x = (l0 + l1) * 0.5; if (margin(x) > 0) l1 = x; else l0 = x; }
      if (r1 - r0 > biTol) { const y = (r0 + r1) * 0.5; if (margin(y) > 0) r0 = y; else r1 = y; }
    }
    out.push([(l0 + l1) * 0.5, (r0 + r1) * 0.5]);
  }
  return out;
}
/** One root of a crossing-cylinder quadratic as a curve in the smaller cylinder's angle. */
const branchOf = (point: (th: number, sign: number) => P3, sign: number) => (th: number) => point(th, sign);

const _ringUnionBoxes = new WeakMap<readonly CurveSegment2[], Float64Array>();
const _tmpSegBox = new Float64Array(4);
const _prBox = new Float64Array(4);

function unionBoxOfRing(ring: readonly CurveSegment2[]): Float64Array {
  let b = _ringUnionBoxes.get(ring);
  if (!b) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < ring.length; i++) {
      boxInto(ring[i], _tmpSegBox);
      if (_tmpSegBox[0] < x0) x0 = _tmpSegBox[0];
      if (_tmpSegBox[1] < y0) y0 = _tmpSegBox[1];
      if (_tmpSegBox[2] > x1) x1 = _tmpSegBox[2];
      if (_tmpSegBox[3] > y1) y1 = _tmpSegBox[3];
    }
    b = new Float64Array(4);
    b[0] = x0; b[1] = y0; b[2] = x1; b[3] = y1;
    _ringUnionBoxes.set(ring, b);
  }
  return b;
}

interface HomogSurface {
  readonly du: number;
  readonly dv: number;
  readonly nu: number;
  readonly nv: number;
  readonly ku: readonly number[];
  readonly kv: readonly number[];
  /** Flat homogeneous control points [wx, wy, wz, w] of length nu * nv * 4 (row-major u, v). */
  readonly hcp: Float64Array;
}
interface NurbsHullNode {
  readonly hs: HomogSurface;
  readonly cp: Float64Array;
  readonly box: readonly [number, number, number, number, number, number];
  readonly diag: number;
  readonly c: readonly [number, number, number];
  readonly n: readonly [number, number, number] | null;
  children: readonly [NurbsHullNode, NurbsHullNode] | null | undefined;
}
const _nurbsHullRoots = new WeakMap<Nurbs, NurbsHullNode | null>();

function buildHullNode(hs: HomogSurface): NurbsHullNode | null {
  const { nu, nv, hcp } = hs, total = nu * nv, cp = new Float64Array(total * 3);
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity, cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < total; i++) {
    const ho = i * 4, po = i * 3, w = hcp[ho + 3];
    if (!(w > 0) || !Number.isFinite(w)) return null;
    const invW = 1 / w, x = hcp[ho] * invW, y = hcp[ho + 1] * invW, z = hcp[ho + 2] * invW;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    cp[po] = x; cp[po + 1] = y; cp[po + 2] = z;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
    cx += x; cy += y; cz += z;
  }
  const inv = total > 0 ? 1 / total : 0;
  const i10 = (nu - 1) * nv * 3, i01 = (nv - 1) * 3, i11 = i10 + i01;
  const ux = cp[i10] - cp[0] + cp[i11] - cp[i01], uy = cp[i10 + 1] - cp[1] + cp[i11 + 1] - cp[i01 + 1], uz = cp[i10 + 2] - cp[2] + cp[i11 + 2] - cp[i01 + 2];
  const vx = cp[i01] - cp[0] + cp[i11] - cp[i10], vy = cp[i01 + 1] - cp[1] + cp[i11 + 1] - cp[i10 + 1], vz = cp[i01 + 2] - cp[2] + cp[i11 + 2] - cp[i10 + 2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, nl = Math.hypot(nx, ny, nz);
  const n: readonly [number, number, number] | null = Number.isFinite(nl) && nl > 1e-12 ? [nx / nl, ny / nl, nz / nl] : null;
  return { hs, cp, box: [x0, y0, z0, x1, y1, z1], diag: Math.hypot(x1 - x0, y1 - y0, z1 - z0), c: [cx * inv, cy * inv, cz * inv], n, children: undefined };
}

function getNurbsHullRoot(s: Nurbs): NurbsHullNode | null {
  if (_nurbsHullRoots.has(s)) return _nurbsHullRoots.get(s)!;
  const rows = s.S.controlPoints, ws = s.S.weights, nu = rows.length, nv = nu > 0 ? rows[0].length : 0;
  if (nu < 2 || nv < 2) { _nurbsHullRoots.set(s, null); return null; }
  const hcp = new Float64Array(nu * nv * 4);
  for (let i = 0, k = 0; i < nu; i++) {
    const row = rows[i], wr = ws[i];
    if (row.length !== nv) { _nurbsHullRoots.set(s, null); return null; }
    for (let j = 0; j < nv; j++) {
      const w = wr[j], p = row[j];
      hcp[k++] = p[0] * w; hcp[k++] = p[1] * w; hcp[k++] = p[2] * w; hcp[k++] = w;
    }
  }
  const root = buildHullNode({ du: s.S.degreeU, dv: s.S.degreeV, nu, nv, ku: s.S.knotsU, kv: s.S.knotsV, hcp });
  _nurbsHullRoots.set(s, root);
  return root;
}

/** Exact rational Boehm split of a homogeneous control-point strip along `K` at strictly interior `t`. */
function splitHomogCurve(p: number, K: readonly number[], n: number, t: number, read: (i: number, out: Float64Array) => void) {
  if (n < 2 || K.length !== n + p + 1 || !(t > K[p] && t < K[n])) return null;
  let k = p, mult = 0;
  while (k < n - 1 && K[k + 1] <= t) k++;
  for (let i = 0; i < K.length; i++) if (K[i] === t) mult++;
  if (mult > p) return null;
  const ins = p - mult, kWork = K.slice(), maxN = n + ins, tmp = new Float64Array(4);
  let cur = new Float64Array(n * 4);
  for (let i = 0; i < n; i++) { read(i, tmp); cur.set(tmp, i * 4); }
  for (let r = 0, curN = n; r < ins; r++, curN++, k++) {
    const next = new Float64Array((curN + 1) * 4);
    next.set(cur.subarray(0, (k - p + 1) * 4));
    for (let i = k - p + 1; i <= k; i++) {
      const denom = kWork[i + p] - kWork[i];
      if (!(denom > 0)) return null;
      const a = (t - kWork[i]) / denom, b = 1 - a, o = i * 4, o0 = o - 4;
      for (let c = 0; c < 4; c++) next[o + c] = a * cur[o + c] + b * cur[o0 + c];
    }
    next.set(cur.subarray(k * 4, curN * 4), (k + 1) * 4);
    kWork.splice(k + 1, 0, t);
    cur = next;
  }
  const first = kWork.indexOf(t), common = first - 1;
  if (first < p + 1 || common < 1 || common >= maxN - 1) return null;
  return { kLo: [...kWork.slice(0, first + p), t], kHi: [t, ...kWork.slice(first)], loCount: common + 1, hiCount: maxN - common, refined: cur, common };
}

function splitHullNode(node: NurbsHullNode): readonly [NurbsHullNode, NurbsHullNode] | null {
  if (node.children !== undefined) return node.children;
  const { du, dv, nu, nv, ku, kv, hcp } = node.hs, cp = node.cp;
  const chord = (i: number, j: number) => Math.hypot(cp[j] - cp[i], cp[j + 1] - cp[i + 1], cp[j + 2] - cp[i + 2]);
  let lenU = 0, lenV = 0;
  for (let i = 0; i < nu - 1; i++) lenU += chord(i * nv * 3, (i + 1) * nv * 3) + chord((i * nv + nv - 1) * 3, ((i + 1) * nv + nv - 1) * 3);
  for (let j = 0; j < nv - 1; j++) lenV += chord(j * 3, (j + 1) * 3) + chord(((nu - 1) * nv + j) * 3, ((nu - 1) * nv + j + 1) * 3);
  const splitAxis = (isU: boolean): readonly [NurbsHullNode, NurbsHullNode] | null => {
    const p = isU ? du : dv, K = isU ? ku : kv, n = isU ? nu : nv, other = isU ? nv : nu, t = 0.5 * (K[p] + K[n]);
    if (!(t > K[p] && t < K[n])) return null;
    let loCount = 0, hiCount = 0, kLo: number[] | null = null, kHi: number[] | null = null;
    let hcpLo: Float64Array | null = null, hcpHi: Float64Array | null = null;
    for (let oIdx = 0; oIdx < other; oIdx++) {
      const res = splitHomogCurve(p, K, n, t, (i, out) => {
        const idx = (isU ? i * nv + oIdx : oIdx * nv + i) * 4;
        out.set(hcp.subarray(idx, idx + 4));
      });
      if (!res) return null;
      if (!hcpLo) {
        loCount = res.loCount; hiCount = res.hiCount; kLo = res.kLo; kHi = res.kHi;
        hcpLo = new Float64Array(loCount * other * 4); hcpHi = new Float64Array(hiCount * other * 4);
      } else if (res.loCount !== loCount || res.hiCount !== hiCount) return null;
      if (isU) {
        for (let i = 0; i < loCount; i++) hcpLo.set(res.refined.subarray(i * 4, i * 4 + 4), (i * nv + oIdx) * 4);
        for (let i = 0; i < hiCount; i++) hcpHi!.set(res.refined.subarray((res.common + i) * 4, (res.common + i + 1) * 4), (i * nv + oIdx) * 4);
      } else {
        hcpLo.set(res.refined.subarray(0, loCount * 4), oIdx * loCount * 4);
        hcpHi!.set(res.refined.subarray(res.common * 4, (res.common + hiCount) * 4), oIdx * hiCount * 4);
      }
    }
    if (!hcpLo || !hcpHi || !kLo || !kHi) return null;
    const mk = (cnt: number, K2: number[], buf: Float64Array) => buildHullNode(isU ? { du, dv, nu: cnt, nv, ku: K2, kv, hcp: buf } : { du, dv, nu, nv: cnt, ku, kv: K2, hcp: buf });
    const a = mk(loCount, kLo, hcpLo), b = mk(hiCount, kHi, hcpHi);
    return a && b ? [a, b] : null;
  };
  const firstU = lenU >= lenV;
  return (node.children = splitAxis(firstU) ?? splitAxis(!firstU));
}

function sepAlong(a: Float64Array, b: Float64Array, dx: number, dy: number, dz: number, pad: number): boolean {
  const l = Math.hypot(dx, dy, dz);
  if (!(l > 1e-12)) return false;
  const x = dx / l, y = dy / l, z = dz / l;
  let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
  for (let i = 0; i < a.length; i += 3) { const v = a[i] * x + a[i + 1] * y + a[i + 2] * z; if (v < a0) a0 = v; if (v > a1) a1 = v; }
  for (let i = 0; i < b.length; i += 3) { const v = b[i] * x + b[i + 1] * y + b[i + 2] * z; if (v < b0) b0 = v; if (v > b1) b1 = v; }
  return a0 > b1 + pad || b0 > a1 + pad;
}

function hullNodesSeparated(a: NurbsHullNode, b: NurbsHullNode, pad: number, depth: number, budget: { left: number }): boolean {
  const ab = a.box, bb = b.box;
  for (let i = 0; i < 3; i++) if (ab[i] > bb[i + 3] + pad || bb[i] > ab[i + 3] + pad) return true;
  const an = a.n, bn = b.n;
  const sep = (dx: number, dy: number, dz: number) => sepAlong(a.cp, b.cp, dx, dy, dz, pad);
  if ((an && sep(an[0], an[1], an[2])) || (bn && sep(bn[0], bn[1], bn[2]))
    || sep(b.c[0] - a.c[0], b.c[1] - a.c[1], b.c[2] - a.c[2])
    || (an && bn && (sep(an[0] + bn[0], an[1] + bn[1], an[2] + bn[2]) || sep(an[0] - bn[0], an[1] - bn[1], an[2] - bn[2])))) return true;
  if (depth >= 6 || budget.left <= 0) return false;
  budget.left--;
  const splitA = a.diag >= b.diag, kids = splitHullNode(splitA ? a : b);
  if (!kids) return false;
  return splitA
    ? hullNodesSeparated(kids[0], b, pad, depth + 1, budget) && hullNodesSeparated(kids[1], b, pad, depth + 1, budget)
    : hullNodesSeparated(a, kids[0], pad, depth + 1, budget) && hullNodesSeparated(a, kids[1], pad, depth + 1, budget);
}
/**
 * Exact hierarchical separating-axis cull on rational NURBS control-point convex hulls (valid when all weights > 0).
 * Uses exact rational Boehm subdivision when parent hulls overlap, guaranteeing zero false culls.
 */
function nurbsHullsSeparated(A: Nurbs, B: Nurbs, pad: number): boolean {
  const ha = getNurbsHullRoot(A), hb = getNurbsHullRoot(B);
  if (!ha || !hb) return false;
  return hullNodesSeparated(ha, hb, pad, 0, { left: 24 });
}
function fastEndpointSurelyOff(into: { surf: Surf }, x: P3, limit: number): boolean {
  const s = into.surf;
  if (s.kind === 'nurbs') {
    const dx = Math.max(s.hullMin[0] - x[0], 0, x[0] - s.hullMax[0]);
    const dy = Math.max(s.hullMin[1] - x[1], 0, x[1] - s.hullMax[1]);
    const dz = Math.max(s.hullMin[2] - x[2], 0, x[2] - s.hullMax[2]);
    return dx * dx + dy * dy + dz * dz > limit * limit;
  }
  return offSurface(into, x, limit) > limit;
}

function revCarrierDist(rev: Revolution, x: P3): number {
  const dx = x[0] - rev.c[0], dy = x[1] - rev.c[1], dz = x[2] - rev.c[2];
  const h = dx * rev.a[0] + dy * rev.a[1] + dz * rev.a[2];
  const rho = Math.hypot(dx - rev.a[0] * h, dy - rev.a[1] * h, dz - rev.a[2] * h);
  const pr = rev.profile;
  if (pr.kind === 'arc') {
    return Math.abs(Math.hypot(rho - pr.c[0], h - pr.c[1]) - pr.r);
  }
  const dr = pr.q[0] - pr.p[0], dh = pr.q[1] - pr.p[1], lenPr = Math.hypot(dr, dh);
  return lenPr > 1e-15 ? Math.abs((rho - pr.p[0]) * dh - (h - pr.p[1]) * dr) / lenPr : Math.hypot(rho - pr.p[0], h - pr.p[1]);
}

function axisArcDisjoint(
  c: number, e1: number, e2: number, r: number,
  t0: number, span: number, ct0: number, st0: number, ct1: number, st1: number,
  boxLo: number, boxHi: number, tol: number,
): boolean {
  const v0 = c + r * (e1 * ct0 + e2 * st0);
  const v1 = c + r * (e1 * ct1 + e2 * st1);
  let lo = v0 < v1 ? v0 : v1;
  let hi = v0 > v1 ? v0 : v1;
  const amp = r * Math.hypot(e1, e2);
  if (amp > 0) {
    let pk = Math.atan2(e2, e1) - t0;
    pk -= Math.floor(pk / TWO_PI) * TWO_PI;
    if (pk <= span) hi = c + amp;
    let tr = pk + Math.PI;
    if (tr >= TWO_PI) tr -= TWO_PI;
    if (tr <= span) lo = c - amp;
  }
  return hi < boxLo - 2 * tol || lo > boxHi + 2 * tol;
}

function subArcDisjointFromBox(
  c0: number, c1: number, c2: number,
  e1x: number, e1y: number, e1z: number,
  e2x: number, e2y: number, e2z: number,
  r: number, t0: number, t1: number,
  bMin: P3, bMax: P3, tol: number,
): boolean {
  const span = t1 - t0;
  if (span >= TWO_PI - 1e-9) return false;
  const ct0 = Math.cos(t0), st0 = Math.sin(t0), ct1 = Math.cos(t1), st1 = Math.sin(t1);
  return axisArcDisjoint(c0, e1x, e2x, r, t0, span, ct0, st0, ct1, st1, bMin[0], bMax[0], tol)
    || axisArcDisjoint(c1, e1y, e2y, r, t0, span, ct0, st0, ct1, st1, bMin[1], bMax[1], tol)
    || axisArcDisjoint(c2, e1z, e2z, r, t0, span, ct0, st0, ct1, st1, bMin[2], bMax[2], tol);
}

// ---- intersections ---------------------------------------------------------------------------------
/** Parameter intervals of a curve (line: t along d from p; circle: φ from the frame's e1) inside a face. */
type Probe = { kind: 'line'; p: P3; d: P3; lo: number; hi: number } | { kind: 'circle'; c: P3; n: P3; e1: P3; r: number; lo: number } | { kind: 'param'; at: (t: number) => P3; lo: number; hi: number };
export function intervals(f: GFace, k: Probe, tol: number, strict = false): [number, number][] {
  const params: number[] = [];
  let probe: CurveSegment2[], past: CurveSegment2[] = [], param: (x: P3) => number, at: (t: number) => P3;
  if (k.kind === 'param') {
    at = k.at;
    // In a cylinder domain the curve is cut where it crosses the domain's seam (θ = ref ± π), so each
    // piece maps continuously.
    const ranges = seamRanges(f, at, k.lo, k.hi);
    // (On a general face the probe's domain map is tabulated like any curve's.)
    const atWithInto = at as ((t: number) => P3) & { readonly into?: (t: number, out: Float64Array) => void };
    const makeDomEval = (): CurveEval2 => {
      if (atWithInto.into) {
        const atInto = atWithInto.into;
        const fn = ((x: number): XY => {
          atInto(x, _to2P3);
          const out: [number, number] = [0, 0];
          to2XYZInto(f, _to2P3[0], _to2P3[1], _to2P3[2], out);
          return out;
        }) as CurveEval2 & { into?: (t: number, out: [number, number]) => void };
        fn.into = (x, out) => { atInto(x, _to2P3); to2XYZInto(f, _to2P3[0], _to2P3[1], _to2P3[2], out); };
        return fn;
      }
      const fn = ((x: number): XY => to2(f, at(x))) as CurveEval2 & { into?: (t: number, out: [number, number]) => void };
      fn.into = (x, out) => { const p = at(x); to2XYZInto(f, p[0], p[1], p[2], out); };
      return fn;
    };
    const domEval = f.surf.kind === 'nurbs' ? null : makeDomEval();
    const pieces = ranges.map(([a, b]) => f.surf.kind === 'nurbs' ? { ...(curve2(f, { kind: 'param', at, t0: a, t1: b }, tol) as Extract<CurveSegment2, { kind: 'curve' }>), t0: a, t1: b } : { kind: 'curve' as const, f: domEval!, t0: a, t1: b });
    for (const [a, b] of ranges) params.push(a, b);
    const rings = regionRings(f.region);
    // (Against a plane's or cylinder's straight boundary edges, a shallow graze inside a chord is looked for too,
    // by bisection: RB K9, D187, #5110. grazeCrossings already skips runs where both adjacent samples stay within tol
    // of the line, so a cut running along a cylinder ruling within rounding noise emits no spurious crossings.)
    const graze = f.surf.kind === 'plane' || f.surf.kind === 'cylinder', m4 = 4 * tol;
    forEachProbeRingHit(pieces, rings, m4, tol, (pr, g) => graze && g.kind === 'line', (pr, x) => {
      params.push(pr.t0 + (pr.t1 - pr.t0) * paramOfCurve(pr, x));
    });
    return insideIntervals(f, params, at, tol, strict);
  }
  if (k.kind === 'line') {
    at = t => addScaled(k.p, k.d, t); param = x => dotSub(x, k.p, k.d) / dot(k.d, k.d);
    const a = to2(f, at(k.lo)), b = to2(f, at(k.hi));
    probe = [lineSeg2(a, f.surf.kind === 'cylinder' ? [a[0], b[1]] : b)];
    params.push(k.lo, k.hi);
  } else {
    const e2 = cross(k.n, k.e1); at = t => add(k.c, addScaled(scale(k.e1, k.r * Math.cos(t)), e2, k.r * Math.sin(t)));
    param = x => { const d = sub(x, k.c); let t = Math.atan2(dot(d, e2), dot(d, k.e1)); while (t < k.lo) t += TWO_PI; while (t >= k.lo + TWO_PI) t -= TWO_PI; return t; };
    // On a cylinder the probe's halves end a quarter turn either side of the face's centre: a point on
    // the domain's seam (θ = ref ± π) maps to either side of it, and a half starting there could land on
    // the wrong side whole (missing where the circle crosses the face).
    let s0 = k.lo;
    if (f.surf.kind === 'cylinder') { const c = f.surf; s0 = param(add(k.c, addScaled(scale(c.e1, Math.cos(c.ref)), c.e2, Math.sin(c.ref)))) - Math.PI / 2; }
    const norm = (t: number) => { while (t < k.lo) t += TWO_PI; while (t >= k.lo + TWO_PI) t -= TWO_PI; return t; };
    const arc: Curve3 = { kind: 'arc', c: k.c, n: k.n, r: k.r, u: dir3(at(s0), k.c), sweep: Math.PI };
    const arc2: Curve3 = { ...arc, u: dir3(at(s0 + Math.PI), k.c) };
    probe = [curve2(f, arc, tol), curve2(f, arc2, tol)];
    // (A cross-section's half that runs past the domain's seam — a line in (U, V) beyond the window — goes on from the
    // window's other side: a face over most of a turn has its edges there too, and the line past the window met none of
    // them. The part past the window is probed there too; the halves stay as they are. L4 fuzz 151, D206.)
    if (f.surf.kind === 'cylinder') { const c = f.surf; past = probe.flatMap(g => wrappedPast(g, c)); }
    params.push(k.lo, norm(s0), norm(s0 + Math.PI), k.lo + TWO_PI);
  }
  const rings = regionRings(f.region), found: P3[] = [], { curveSnapTol } = booleanTolerancesFromBase(tol), m4 = 4 * tol;
  forEachProbeRingHit(probe, rings, m4, tol, () => false, (_pr, x) => {
    const y = to3(f, x); found.push(y); params.push(param(y));
  });
  // (Only crossings the halves did not find: on a face round the whole turn the seam's is found by both.)
  forEachProbeRingHit(past, rings, m4, tol, () => false, (_pr, x) => {
    const y = to3(f, x); if (!found.some(q => dist(q, y) <= curveSnapTol)) params.push(param(y));
  });
  return insideIntervals(f, params, at, tol, strict);
}
function forEachProbeRingHit<P extends CurveSegment2>(
  probes: readonly P[],
  rings: readonly (readonly CurveSegment2[])[],
  m4: number,
  tol: number,
  useGraze: (pr: P, g: CurveSegment2) => boolean,
  onHit: (pr: P, x: XY) => void,
): void {
  for (const pr of probes) {
    boxInto(pr, _prBox);
    const px0 = _prBox[0], py0 = _prBox[1], px1 = _prBox[2], py1 = _prBox[3];
    for (const ring of rings) {
      const rb = unionBoxOfRing(ring);
      if (rb[0] - px1 > m4 || px0 - rb[2] > m4 || rb[1] - py1 > m4 || py0 - rb[3] > m4) continue;
      for (const g of ring) if (!segmentsApart(pr, g, tol)) for (const x of intersectSegments(pr, g, tol, useGraze(pr, g))) onHit(pr, x);
    }
  }
}
/** The parts of a line along U in a cylinder's domain that run past its window's ends, each moved by a turn into the window. */
function wrappedPast(g: CurveSegment2, c: Cylinder): CurveSegment2[] {
  if (g.kind !== 'line' || g.a[1] !== g.b[1]) return [];
  const w0 = Math.min(c.s * c.r * (c.ref - Math.PI), c.s * c.r * (c.ref + Math.PI)), w1 = Math.max(c.s * c.r * (c.ref - Math.PI), c.s * c.r * (c.ref + Math.PI)), turn = w1 - w0;
  const lo = Math.min(g.a[0], g.b[0]), hi = Math.max(g.a[0], g.b[0]), v = g.a[1], out: CurveSegment2[] = [];
  if (hi > w1) { const b = Math.min(w1, hi - turn); if (b > w0) out.push({ ...g, a: [w0, v], b: [b, v] }); }
  if (lo < w0) { const a = Math.max(w0, lo + turn); if (w1 > a) out.push({ ...g, a: [a, v], b: [w1, v] }); }
  return out;
}
/**
 * A parameter strictly inside a traced curve where it passes within curveSnapTol of a pole of either face's surface
 * (nearest of 64 samples, then a golden-section search), or null; the curve's own ends are left to `toPoles` (D208).
 */
function throughPole(k: Extract<Curve3, { kind: 'param' }>, fa: GFace, fb: GFace, tols: BooleanTolerances): number | null {
  const span = k.t1 - k.t0, { curveSnapTol } = tols;
  for (const f of [fa, fb]) {
    if (f.surf.kind !== 'nurbs') continue;
    for (const pole of f.surf.poles) {
      let best = 0, bd = Infinity;
      for (let i = 0; i <= 64; i++) { const d = dist(k.at(k.t0 + span * i / 64), pole.point); if (d < bd) { bd = d; best = i; } }
      if (best === 0 || best === 64) continue;
      let lo = k.t0 + span * (best - 1) / 64, hi = k.t0 + span * (best + 1) / 64;
      for (let it = 0; it < 60; it++) { const m1 = hi - (hi - lo) * 0.6180339887, m2 = lo + (hi - lo) * 0.6180339887; if (dist(k.at(m1), pole.point) < dist(k.at(m2), pole.point)) hi = m2; else lo = m1; }
      const t = (lo + hi) / 2;
      if (dist(k.at(t), pole.point) <= curveSnapTol && dist(k.at(t), k.at(k.t0)) > curveSnapTol && dist(k.at(t), k.at(k.t1)) > curveSnapTol) return t;
    }
  }
  return null;
}
/**
 * An open chain marched with `skipNear: alongWithin` can terminate a fraction of a step short of a
 * tangent shared curve in `along` (where `nA × nB → 0`, e.g. a swept cylinder meeting its own tangent
 * torus bend). Extend any open endpoint that aims directly at a curve in `along` within `2 * reach`
 * cleanly onto that curve so the face splits across the tangent seam instead of leaving a dangling cut.
 */
function toAlongBoundary(
  chain: IntersectionChain,
  along: readonly Curve3[],
  fa: GFace,
  fb: GFace,
  boxA: readonly [XY, XY],
  boxB: readonly [XY, XY],
  reach: number,
  tols: BooleanTolerances,
): IntersectionChain {
  if (chain.closed || chain.points.length < 2 || !along.length) return chain;
  const tol = tols.baseTol, maxDist = 2 * reach;
  let { points, tangents, uvA, uvB } = chain;
  for (const end of [0, 1] as const) {
    const i = end ? points.length - 1 : 0;
    const adj = end ? points.length - 2 : 1;
    const x = points[i];
    const dirRaw = sub(x, points[adj]);
    const dirLen = len(dirRaw);
    if (!(dirLen > 1e-12)) continue;
    const outDir = div3(dirRaw, dirLen);
    let bestQ: P3 | null = null;
    let bestD = maxDist;
    for (const k of along) {
      const N = 32;
      let u0 = 0, d0 = Infinity;
      for (let s = 0; s <= N; s++) {
        const d = dist(pointOf(k, s / N), x);
        if (d < d0) { d0 = d; u0 = s / N; }
      }
      if (d0 > maxDist + dist(pointOf(k, 1 / N), pointOf(k, 0))) continue;
      let lo = Math.max(0, u0 - 1 / N), hi = Math.min(1, u0 + 1 / N);
      for (let it = 0; it < 48 && hi - lo > 1e-14; it++) {
        const m1 = lo + (hi - lo) * 0.382, m2 = lo + (hi - lo) * 0.618;
        if (dist(pointOf(k, m1), x) < dist(pointOf(k, m2), x)) hi = m2;
        else lo = m1;
      }
      const q = pointOf(k, 0.5 * (lo + hi));
      const diff = sub(q, x);
      const d = len(diff);
      if (d <= tol || d > bestD) continue;
      if (dot(diff, outDir) < 0.5 * d) continue;
      const pa = to2(fa, q), pb = to2(fb, q);
      if (!inBox(pa, boxA, tol * 10) || !inBox(pb, boxB, tol * 10)) continue;
      bestD = d;
      bestQ = q;
    }
    if (!bestQ) continue;
    // Insert intermediate points projected onto both surfaces so the cubic chain stays strictly
    // within surface tolerance across the gap to the tangent boundary curve (avoids chord sagitta).
    const bridgePts: P3[] = [];
    const bridgeUva: XY[] = [];
    const bridgeUvb: XY[] = [];
    const subSteps = clamp(Math.ceil(bestD / Math.max(reach * 0.15, tol * 100)), 4, 8);
    for (let si = 1; si < subSteps; si++) {
      const f = si / subSteps;
      let m: P3 = lerp(x, bestQ, f);
      let ma = to2(fa, m), mb = to2(fb, m);
      for (let it = 0; it < 12; it++) {
        m = to3(fa, ma);
        mb = to2(fb, m);
        m = to3(fb, mb);
        ma = to2(fa, m);
        const da = dist(to3(fa, ma), m);
        if (da <= tol * 0.1) break;
      }
      if (inBox(ma, boxA, tol * 10) && inBox(mb, boxB, tol * 10)) {
        bridgePts.push(m);
        bridgeUva.push(ma);
        bridgeUvb.push(mb);
      }
    }
    const pa = to2(fa, bestQ), pb = to2(fb, bestQ);
    const tailPts = [...bridgePts, bestQ];
    const tailUva = [...bridgeUva, pa];
    const tailUvb = [...bridgeUvb, pb];
    if (end) {
      const nextPts = [...points, ...tailPts];
      const nextTans = [...tangents];
      for (let k = points.length; k < nextPts.length; k++) {
        const prev = nextPts[k - 1];
        const next = k + 1 < nextPts.length ? nextPts[k + 1] : nextPts[k];
        const dv = sub(next, prev);
        nextTans.push(len(dv) > 1e-12 ? unit(dv) : tangents[tangents.length - 1]);
      }
      points = nextPts;
      tangents = nextTans;
      uvA = [...uvA, ...tailUva];
      uvB = [...uvB, ...tailUvb];
    } else {
      const headPts = [...tailPts].reverse();
      const headUva = [...tailUva].reverse();
      const headUvb = [...tailUvb].reverse();
      const nextPts = [...headPts, ...points];
      const headTans: P3[] = [];
      for (let k = 0; k < headPts.length; k++) {
        const prev = k > 0 ? nextPts[k - 1] : nextPts[k];
        const next = nextPts[k + 1];
        const dv = sub(next, prev);
        headTans.push(len(dv) > 1e-12 ? unit(dv) : tangents[0]);
      }
      points = nextPts;
      tangents = [...headTans, ...tangents];
      uvA = [...headUva, ...uvA];
      uvB = [...headUvb, ...uvB];
    }
  }
  return points === chain.points ? chain : { points, tangents, closed: false, uvA, uvB };
}

function toPoles(chain: IntersectionChain, fa: GFace, fb: GFace, boxA: readonly [XY, XY], boxB: readonly [XY, XY], reach: number, tols: BooleanTolerances): IntersectionChain {
  if (chain.closed || chain.points.length < 2) return chain;
  const tol = tols.baseTol, { curveSnapTol, broadPhasePadTol } = tols;
  let { points, tangents, uvA, uvB } = chain;
  for (const end of [0, 1] as const) {
    const i = end ? points.length - 1 : 0, x = points[i];
    for (const [f, g] of [[fa, fb], [fb, fa]] as const) {
      if (f.surf.kind !== 'nurbs') continue;
      const pole = f.surf.poles.find(o => dist(o.point, x) > tol && dist(o.point, x) <= reach && offSurface(g, o.point, curveSnapTol) <= tol);
      if (!pole) continue;
      let k = i;
      const march = points, behind = (j: number, from: number) => dotSub(march[j], march[from], sub(pole.point, march[j])) < 0;
      const overshootStep = (j: number, from: number) => dist(march[j], pole.point) <= reach
        && (dist(march[from], pole.point) <= dist(march[j], pole.point) || dotSub(march[from], pole.point, sub(march[j], pole.point)) <= 0);
      if (dist(x, pole.point) <= broadPhasePadTol) {
        if (end) while (k > 1 && behind(k, k - 1)) k--;
        else while (k < points.length - 2 && behind(k, k + 1)) k++;
      } else {
        if (end) while (k > 1 && behind(k, k - 1) && overshootStep(k, k - 1)) k--;
        else while (k < points.length - 2 && behind(k, k + 1) && overshootStep(k, k + 1)) k++;
      }
      const own = (f === fa ? uvA : uvB)[k], at: XY = pole.along === 0 ? [own[0], pole.at] : [pole.at, own[1]], other = to2(g, pole.point);
      const [pa, pb] = f === fa ? [at, other] : [other, at];
      if (!inBox(pa, boxA, tol) || !inBox(pb, boxB, tol)) continue;
      if (k !== i) { const [s0, s1] = end ? [0, k + 1] : [k, points.length]; points = points.slice(s0, s1); tangents = tangents.slice(s0, s1); uvA = uvA.slice(s0, s1); uvB = uvB.slice(s0, s1); }
      const y = points[end ? points.length - 1 : 0], t = unit(end ? sub(pole.point, y) : sub(y, pole.point));
      if (points.length >= 2) {
        const adj = points[end ? points.length - 2 : 1];
        const prevDir = unit(end ? sub(y, adj) : sub(adj, y));
        if (dot(prevDir, t) < -0.5) continue;
      }
      if (end) { points = points.concat([pole.point]); tangents = tangents.concat([t]); uvA = uvA.concat([pa]); uvB = uvB.concat([pb]); }
      else { points = [pole.point].concat(points); tangents = [t].concat(tangents); uvA = [pa].concat(uvA); uvB = [pb].concat(uvB); }
      break;
    }
  }
  return points === chain.points ? chain : { points, tangents, closed: false, uvA, uvB };
}
/** A curve's parameter range cut where it crosses a cylinder face's domain seam (θ = ref ± π), so each piece maps continuously. */
export function seamRanges(f: GFace, at: (t: number) => P3, lo: number, hi: number): [number, number][] {
  if (f.surf.kind !== 'cylinder') return [[lo, hi]];
  const ranges: [number, number][] = [], n = 256, U = (t: number) => to2(f, at(t))[0], jump = Math.PI * f.surf.r;
  let start = lo, prev = U(lo);
  for (let i = 1; i <= n; i++) {
    let t = lo + (hi - lo) * i / n; const u = U(t);
    if (Math.abs(u - prev) > jump) {
      let a = lo + (hi - lo) * (i - 1) / n, b = t; const ua = U(a);
      for (let it = 0; it < 60; it++) { const m = (a + b) / 2; if (Math.abs(U(m) - ua) > jump) b = m; else a = m; }
      ranges.push([start, a]); start = b; t = b;
    }
    prev = U(t);
  }
  ranges.push([start, hi]);
  return ranges;
}
/** Sorted parameters → the intervals between them whose middles lie in the face. */
export function insideIntervals(f: GFace, params: number[], at: (t: number) => P3, tol: number, strict = false): [number, number][] {
  params.sort((a, b) => a - b);
  const out: [number, number][] = [], { curveSnapTol } = booleanTolerancesFromBase(tol);
  for (let i = 0; i + 1 < params.length; i++) {
    const a = params[i], b = params[i + 1]; if (b - a <= 1e-12 * Math.max(1, Math.abs(a))) continue;
    const x = at((a + b) / 2);
    if (locateInRegion(to2(f, x), f.region, tol) === 'out') continue;
    // On a general patch a point off it projects onto its edge: only points on the patch count.
    if (strict && f.surf.kind === 'nurbs' && dist(to3(f, to2(f, x)), x) > curveSnapTol) continue;
    if (out.length && Math.abs(out[out.length - 1][1] - a) <= 1e-12 * Math.max(1, Math.abs(a))) out[out.length - 1][1] = b; else out.push([a, b]);
  }
  return out;
}

/** The source curves already cut into a face along a contact (each once). */
const contactCuts = new WeakMap<GFace, Set<unknown>>();
function collectFaceEdgeCurves3(f: GFace, tol: number): readonly Curve3[] {
  if (f.surf.kind === 'nurbs' && f.rawEdges3) return f.rawEdges3;
  const out: Curve3[] = [];
  const rings = regionRings(f.region);
  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri];
    for (let si = 0; si < ring.length; si++) out.push(curve3Of(f, ring[si], tol));
  }
  return out;
}
function subCurve3(k: Curve3, uLo: number, uHi: number): Curve3 {
  if (k.kind === 'line') return { ...k, p: pointOf(k, uLo), q: pointOf(k, uHi) };
  if (k.kind === 'arc') {
    const ang = k.sweep * uLo, ca = Math.cos(ang), sa = Math.sin(ang);
    const v = cross(k.n, k.u);
    return { ...k, u: addScaled(scale(k.u, ca), v, sa), sweep: k.sweep * (uHi - uLo) };
  }
  return { ...k, t0: k.t0 + (k.t1 - k.t0) * uLo, t1: k.t0 + (k.t1 - k.t0) * uHi };
}
/**
 * For a bounded NURBS face `g`, find the maximal sub-interval `[uLo, uHi] ⊆ [0, 1]` where curve `k` lies on `g`
 * within `tol` (used when a rolling-ball fillet tool's contact edge extends past the finite domain of `g`, #5015).
 */
function onSurfaceSpan(k: Curve3, g: GFace, tol: number): [number, number] | null {
  const N = 8;
  let first = -1, last = -1;
  for (let i = 0; i <= N; i++) {
    if (offSurface(g, pointOf(k, i / N), tol) <= tol) {
      if (first < 0) first = i;
      last = i;
    }
  }
  if (first < 0) return null;
  let uLo = first / N;
  if (first > 0) {
    let lo = (first - 1) / N, hi = uLo;
    for (let it = 0; it < 40; it++) {
      const mid = 0.5 * (lo + hi);
      if (offSurface(g, pointOf(k, mid), tol) <= tol) hi = mid; else lo = mid;
    }
    uLo = hi;
  }
  let uHi = last / N;
  if (last < N) {
    let lo = uHi, hi = (last + 1) / N;
    for (let it = 0; it < 40; it++) {
      const mid = 0.5 * (lo + hi);
      if (offSurface(g, pointOf(k, mid), tol) <= tol) lo = mid; else hi = mid;
    }
    uHi = lo;
  }
  if (!(uHi - uLo > 1e-6)) return null;
  if (!(dist(pointOf(k, uLo), pointOf(k, uHi)) > tol)) return null;
  if (!AT_FIFTHS.every(u => offSurface(g, pointOf(k, uLo + (uHi - uLo) * u), tol) <= tol)) return null;
  return [uLo, uHi];
}
/** Whether one of f's boundary edges lies on g's surface (wholly, or on a non-degenerate sub-span of a bounded NURBS face). */
export function edgeOnSurface(f: GFace, g: GFace, tol: number): boolean {
  const edgeCurves3 = collectFaceEdgeCurves3(f, tol);
  for (let i = 0; i < edgeCurves3.length; i++) {
    const k = edgeCurves3[i];
    if (AT_QUARTERS.every(u => offSurface(g, pointOf(k, u), tol) <= tol)) return true;
    if (g.surf.kind === 'nurbs' && onSurfaceSpan(k, g, tol) !== null) return true;
  }
  return false;
}
export function finiteContactOn(stock: GFace, face: string): boolean {
  if (!stock.finiteContacts) return false;
  for (const record of stock.finiteContacts.values()) if (record.ranges.length && record.owners.includes(face)) return true;
  return false;
}

/** A face's domain box for marching (its boundary's samples, padded; a patch's clamped to its domain), made once a face. */
const marchBoxes = new WeakMap<GFace, [XY, XY]>();
const marchPatches = new WeakMap<GFace, Patch>();
/**
 * Whether a patch keeps more than `gap` from a plane or an infinite cylinder: every control point (the patch lies in their
 * hull, weights positive) on one side of the plane; or, about the cylinder's axis, every one inside it by `gap`, or every
 * one beyond a line tangent to its section, pushed out by `gap`, square to their mean direction. Conservative: false
 * whenever it cannot tell.
 */
function patchClearOf(n: Nurbs, s: Plane | Cylinder, gap: number): boolean {
  const P = n.S.controlPoints, W = n.S.weights;
  for (const row of W) for (const w of row) if (!(w > 0)) return false;
  if (s.kind === 'plane') {
    let above = 0, below = 0, count = 0;
    for (const row of P) for (const q of row) { const d = dotSub(q, s.o, s.n); count++; if (d > gap) above++; else if (d < -gap) below++; else return false; }
    return above === count || below === count;
  }
  // Radial vectors of the control points (off the axis), their mean.
  let inside = true, mx = 0, my = 0, mz = 0; const R: P3[] = [];
  for (const row of P) for (const q of row) {
    const d = sub(q, s.c), w = subScaled(d, s.a, dot(d, s.a));
    R.push(w); mx += w[0]; my += w[1]; mz += w[2];
    if (!(len(w) < s.r - gap)) inside = false;
  }
  if (inside) return true;
  const m = Math.hypot(mx, my, mz); if (!(m > 0)) return false;
  const h: P3 = [mx / m, my / m, mz / m];
  for (const w of R) if (!(dot(w, h) > s.r + gap)) return false;
  return true;
}
/**
 * Exact conservative Boehm-subdivision broadphase cull of a rational NURBS patch against a finite cylindrical face.
 * Every control-point sub-hull encloses its surface sub-patch (positive weights), so pruning sub-hulls that are
 * disjoint from the cylinder face's AABB, strictly inside `r - gap`, or strictly past a tangent separating plane
 * proves zero intersection without running the surface–surface marcher (#6004).
 */
function hullNodeClearOfCylinderFace(
  node: NurbsHullNode,
  cyl: Cylinder,
  fMin: P3,
  fMax: P3,
  gap: number,
  depth: number,
  budget: { left: number },
): boolean {
  const b = node.box;
  if (
    b[0] > fMax[0] + gap || b[3] < fMin[0] - gap
    || b[1] > fMax[1] + gap || b[4] < fMin[1] - gap
    || b[2] > fMax[2] + gap || b[5] < fMin[2] - gap
  ) return true;
  const cp = node.cp, rIn = cyl.r - gap, rIn2 = rIn > 0 ? rIn * rIn : -1, rOut = cyl.r + gap;
  const cx = cyl.c[0], cy = cyl.c[1], cz = cyl.c[2];
  const ax = cyl.a[0], ay = cyl.a[1], az = cyl.a[2];
  let allInside = rIn2 > 0, mx = 0, my = 0, mz = 0;
  for (let i = 0; i < cp.length; i += 3) {
    const dx = cp[i] - cx, dy = cp[i + 1] - cy, dz = cp[i + 2] - cz;
    const proj = dx * ax + dy * ay + dz * az;
    const wx = dx - proj * ax, wy = dy - proj * ay, wz = dz - proj * az;
    mx += wx; my += wy; mz += wz;
    if (allInside && !(wx * wx + wy * wy + wz * wz < rIn2)) allInside = false;
  }
  if (allInside) return true;
  const ml = Math.hypot(mx, my, mz);
  if (ml > 1e-12) {
    const hx = mx / ml, hy = my / ml, hz = mz / ml;
    let allOutside = true;
    for (let i = 0; i < cp.length; i += 3) {
      const dx = cp[i] - cx, dy = cp[i + 1] - cy, dz = cp[i + 2] - cz;
      const proj = dx * ax + dy * ay + dz * az;
      const wx = dx - proj * ax, wy = dy - proj * ay, wz = dz - proj * az;
      if (!(wx * hx + wy * hy + wz * hz > rOut)) { allOutside = false; break; }
    }
    if (allOutside) return true;
  }
  if (depth >= 5 || budget.left <= 0) return false;
  budget.left--;
  const kids = splitHullNode(node);
  if (!kids) return false;
  return hullNodeClearOfCylinderFace(kids[0], cyl, fMin, fMax, gap, depth + 1, budget)
    && hullNodeClearOfCylinderFace(kids[1], cyl, fMin, fMax, gap, depth + 1, budget);
}
function patchClearOfCylinderFace(n: Nurbs, cylFace: GFace, gap: number): boolean {
  if (cylFace.surf.kind !== 'cylinder') return false;
  const root = getNurbsHullRoot(n);
  if (!root) return false;
  return hullNodeClearOfCylinderFace(root, cylFace.surf, cylFace.min, cylFace.max, gap, 0, { left: 32 });
}
/**
 * Exact Jordan-curve test proving that the entire 2D rectangle `[u0, u1] × [v0, v1]` in `face.region`'s
 * parameter domain lies strictly outside `face.region` (contains no boundary endpoint, crosses no boundary
 * segment, and its center is strictly `'out'`, #5923).
 */
function uvBoxStrictlyOutsideRegion(
  u0: number, u1: number, v0: number, v1: number,
  face: GFace, snapTol: number,
): boolean {
  const cx = 0.5 * (u0 + u1), cy = 0.5 * (v0 + v1);
  if (locateInRegion([cx, cy], face.region, snapTol) !== 'out') return false;
  const sb = new Float64Array(4);
  let edges: CurveSegment2[] | null = null;
  for (const ring of regionRings(face.region)) {
    for (let si = 0; si < ring.length; si++) {
      const seg = ring[si];
      boxInto(seg, sb);
      if (sb[2] < u0 || sb[0] > u1 || sb[3] < v0 || sb[1] > v1) continue;
      const p0 = segAtAny(seg, 0);
      if (p0[0] >= u0 && p0[0] <= u1 && p0[1] >= v0 && p0[1] <= v1) return false;
      if (!edges) {
        edges = [
          lineSeg2([u0, v0], [u1, v0]),
          lineSeg2([u1, v0], [u1, v1]),
          lineSeg2([u1, v1], [u0, v1]),
          lineSeg2([u0, v1], [u0, v0]),
        ];
      }
      for (let ei = 0; ei < 4; ei++) {
        if (intersectSegments(edges[ei], seg, snapTol).length > 0) return false;
      }
    }
  }
  return true;
}
/**
 * Exact conservative 3D-ball-to-cylinder-UV region cull: projects `other`'s 3D AABB bounding ball onto
 * `cylFace`'s `(s·r·θ, z)` domain via exact `arcsin(rad / rho)` angular bounds and proves disjointness
 * from `cylFace.region` via Jordan-curve test before running the surface marcher (#5923).
 */
function cylRegionClearOfBox(cylFace: GFace, other: GFace, gap: number, snapTol: number): boolean {
  if (cylFace.surf.kind !== 'cylinder') return false;
  const cyl = cylFace.surf;
  const mx = 0.5 * (other.min[0] + other.max[0]);
  const my = 0.5 * (other.min[1] + other.max[1]);
  const mz = 0.5 * (other.min[2] + other.max[2]);
  const rad = 0.5 * dist(other.max, other.min);
  const dx = mx - cyl.c[0], dy = my - cyl.c[1], dz = mz - cyl.c[2];
  const h = dx * cyl.a[0] + dy * cyl.a[1] + dz * cyl.a[2];
  const wx = dx - h * cyl.a[0], wy = dy - h * cyl.a[1], wz = dz - h * cyl.a[2];
  const rho = Math.hypot(wx, wy, wz);
  if (!(rho > rad + 1e-6 * Math.max(1, cyl.r))) return false;
  const dTheta = Math.asin(Math.min(1, rad / rho));
  if (dTheta >= Math.PI * 0.45) return false;
  let th = Math.atan2(wx * cyl.e2[0] + wy * cyl.e2[1] + wz * cyl.e2[2], wx * cyl.e1[0] + wy * cyl.e1[1] + wz * cyl.e1[2]);
  while (th < cyl.ref - Math.PI) th += TWO_PI;
  while (th >= cyl.ref + Math.PI) th -= TWO_PI;
  if (th - dTheta <= cyl.ref - Math.PI + 1e-6 || th + dTheta >= cyl.ref + Math.PI - 1e-6) return false;
  const pad = Math.max(gap, snapTol * 2);
  const uMid = cyl.s * cyl.r * th, du = cyl.r * dTheta + pad;
  return uvBoxStrictlyOutsideRegion(uMid - du, uMid + du, h - rad - pad, h + rad + pad, cylFace, snapTol);
}
let _lastCutPairUsedMarch = false;
export function lastCutPairUsedMarch(): boolean { return _lastCutPairUsedMarch; }

function tryRevolutionPairCuts(
  fa: GFace,
  fb: GFace,
  A: Surf,
  B: Surf,
  tol: number,
  span: number,
  curveSnapTol: number,
  touched: P3[] | null,
  surfaceTouches: { x: P3; n: P3 }[] | null,
  addCut: (k: Curve3) => void,
  state: { sphereCylinderPair: boolean },
): boolean {
  const atProfileEdge = (R: Revolution, rho: number, h: number): boolean =>
    isAtRevolutionProfileEdge(R, rho, h, curveSnapTol);
  const revOf = (S: Surf): Revolution | null => S.kind === 'cylinder' ? { c: S.c, a: S.a, e1: S.e1, e2: S.e2, profile: { kind: 'line', p: [S.r, -span], q: [S.r, span] } } : S.kind === 'nurbs' ? (S.rev === undefined ? (S.rev = revolutionOf(S.S, S.size + 1)) : S.rev) : null;
  // A curve's parameter ranges on patches of revolution (off a patch its map into the domain
  // jumps); the faces' own intervals are found within them.
  const patchIntervalsMargin = (marginOf: (t: number) => number, lo: number, hi: number): [number, number][] => {
    const N = 256, out: [number, number][] = [];
    const step = (hi - lo) / N;
    const biTol = 1e-14 * Math.max(1, hi - lo);
    const m0 = marginOf(lo);
    _patchMargins[0] = m0;
    let start: number | null = m0 >= -1e-12 ? lo : null, prev = start !== null;
    for (let i = 1; i <= N; i++) {
      const t = lo + step * i, mv = marginOf(t);
      _patchMargins[i] = mv;
      const now = mv >= -1e-12;
      if (now !== prev) {
        let a = lo + step * (i - 1), b = t;
        for (let k = 0; k < 60 && b - a > biTol; k++) {
          const mid = (a + b) * 0.5;
          if ((marginOf(mid) >= -1e-12) === prev) a = mid; else b = mid;
        }
        const x = (a + b) * 0.5;
        if (now) start = x; else { out.push([start!, x]); start = null; }
      }
      prev = now;
    }
    if (start !== null) out.push([start, hi]);
    // (A curve that dips onto a patch between two samples — a plane's conic across a patch's corner, 0.035 mm of it, under
    // a 256th of the turn: L4 fuzz 2, D203 — is found where the patch's margin peaks between samples outside it.)
    appendAll(out, betweenSamples(marginOf, lo, hi, N, out, _patchMargins));
    out.sort((x, y) => x[0] - y[0]);
    return out.filter(([a, b]) => b - a > 1e-9 * Math.max(1, hi - lo));
  };
  const patchIntervals = (revs: readonly Revolution[], at: (t: number) => P3, lo: number, hi: number): [number, number][] => {
    if (!revs.length) return [[lo, hi]];
    if (revs.length === 1) {
      const R0 = revs[0];
      return patchIntervalsMargin(t => patchMargin(R0, at(t)), lo, hi);
    }
    return patchIntervalsMargin(t => {
      const p = at(t);
      let m = Infinity;
      for (let ri = 0; ri < revs.length; ri++) { const v = patchMargin(revs[ri], p); if (v < m) m = v; }
      return m;
    }, lo, hi);
  };
  const activePatchRevs = (): Revolution[] => {
    const revs: Revolution[] = [];
    if (A.kind === 'nurbs' && A.rev?.patch) revs.push(A.rev);
    if (B.kind === 'nurbs' && B.rev?.patch) revs.push(B.rev);
    return revs;
  };
  const onPatches = (at: (t: number) => P3, lo: number, hi: number): [number, number][] =>
    patchIntervals(activePatchRevs(), at, lo, hi);
  const piece = (at: (t: number) => P3, lo: number, hi: number, make: (a: number, b: number) => Curve3) => {
    // Probe the cheaper face (plane before cylinder before nurbs) first; overlaps(ia, ib) is commutative.
    const swap = A.kind === 'nurbs' && B.kind !== 'nurbs';
    const first = swap ? fb : fa, second = swap ? fa : fb;
    for (const [l, h] of onPatches(at, lo, hi)) {
      const ia = intervals(first, { kind: 'param', at, lo: l, hi: h }, tol, true); if (!ia.length) continue;
      for (const [a, b] of overlaps(ia, intervals(second, { kind: 'param', at, lo: l, hi: h }, tol, true))) if (dist(at(b), at(a)) > tol || b - a > 1e-6) addCut(make(a, b));
    }
  };
  const arcAround = (centre: P3, n: P3, e1: P3, r: number) => {
    if (r <= tol) return;
    // Tight 3D circle AABB early rejection against both faces before any interval/patch sampling.
    const c0 = centre[0], c1 = centre[1], c2 = centre[2];
    const n0 = n[0], n1 = n[1], n2 = n[2];
    const ex = r * Math.sqrt(Math.max(0, 1 - n0 * n0));
    const ey = r * Math.sqrt(Math.max(0, 1 - n1 * n1));
    const ez = r * Math.sqrt(Math.max(0, 1 - n2 * n2));
    if (c0 + ex < fa.min[0] - tol || c0 - ex > fa.max[0] + tol || c1 + ey < fa.min[1] - tol || c1 - ey > fa.max[1] + tol || c2 + ez < fa.min[2] - tol || c2 - ez > fa.max[2] + tol) return;
    if (c0 + ex < fb.min[0] - tol || c0 - ex > fb.max[0] + tol || c1 + ey < fb.min[1] - tol || c1 - ey > fb.max[1] + tol || c2 + ez < fb.min[2] - tol || c2 - ez > fb.max[2] + tol) return;
    const e2 = cross(n, e1);
    const e1x = e1[0], e1y = e1[1], e1z = e1[2], e2x = e2[0], e2y = e2[1], e2z = e2[2];
    const at = ((t: number): P3 => {
      const ct = r * Math.cos(t), st = r * Math.sin(t);
      return [c0 + e1x * ct + e2x * st, c1 + e1y * ct + e2y * st, c2 + e1z * ct + e2z * st];
    }) as ((t: number) => P3) & { into?: (t: number, out: Float64Array) => void };
    at.into = (t, out) => {
      const ct = r * Math.cos(t), st = r * Math.sin(t);
      out[0] = c0 + e1x * ct + e2x * st; out[1] = c1 + e1y * ct + e2y * st; out[2] = c2 + e1z * ct + e2z * st;
    };
    const revs = activePatchRevs();
    const onCirclePatches = (lo: number, hi: number): [number, number][] => {
      if (!revs.length) return [[lo, hi]];
      if (revs.length === 1) {
        const R0 = revs[0];
        return patchIntervalsMargin(t => {
          const ct = r * Math.cos(t), st = r * Math.sin(t);
          return patchMarginXYZ(R0, c0 + e1x * ct + e2x * st, c1 + e1y * ct + e2y * st, c2 + e1z * ct + e2z * st);
        }, lo, hi);
      }
      return patchIntervalsMargin(t => {
        const ct = r * Math.cos(t), st = r * Math.sin(t);
        const px = c0 + e1x * ct + e2x * st, py = c1 + e1y * ct + e2y * st, pz = c2 + e1z * ct + e2z * st;
        let m = Infinity;
        for (let ri = 0; ri < revs.length; ri++) { const v = patchMarginXYZ(revs[ri], px, py, pz); if (v < m) m = v; }
        return m;
      }, lo, hi);
    };
    // When one face is a plane containing the circle (or a coaxial cylinder), probe it once with exact
    // circle/line segments and restrict the other face's probe to only the overlapping parameter ranges.
    const isAnalyticCircleHost = (S: Surf) =>
      (S.kind === 'plane' && Math.abs(Math.abs(dot(S.n, n)) - 1) <= 1e-9)
      || (S.kind === 'cylinder' && Math.abs(Math.abs(dot(S.a, n)) - 1) <= 1e-9 && len(cross(sub(centre, S.c), S.a)) <= tol);
    const fastFace = isAnalyticCircleHost(A) ? fa : isAnalyticCircleHost(B) ? fb : null;
    if (fastFace) {
      const other = fastFace === fa ? fb : fa;
      const ip = intervals(fastFace, { kind: 'circle', c: centre, n, e1, r, lo: 0 }, tol, true);
      if (!ip.length) return;
      for (const [p0, p1] of ip) {
        if (subArcDisjointFromBox(c0, c1, c2, e1x, e1y, e1z, e2x, e2y, e2z, r, p0, p1, other.min, other.max, tol)) continue;
        for (const [l, h] of onCirclePatches(p0, p1)) {
          if ((l > p0 || h < p1) && subArcDisjointFromBox(c0, c1, c2, e1x, e1y, e1z, e2x, e2y, e2z, r, l, h, other.min, other.max, tol)) continue;
          for (const [a, b] of intervals(other, { kind: 'param', at, lo: l, hi: h }, tol, true))
            if (dist(at(b), at(a)) > tol || b - a > 1e-6) addCut({ kind: 'arc', c: centre, n, r, u: dir3(at(a), centre), sweep: b - a });
        }
      }
      return;
    }
    const swap = A.kind === 'nurbs' && B.kind !== 'nurbs';
    const first = swap ? fb : fa, second = swap ? fa : fb;
    for (const [l, h] of onCirclePatches(0, TWO_PI)) {
      const ia = intervals(first, { kind: 'param', at, lo: l, hi: h }, tol, true); if (!ia.length) continue;
      for (const [a, b] of overlaps(ia, intervals(second, { kind: 'param', at, lo: l, hi: h }, tol, true)))
        if (dist(at(b), at(a)) > tol || b - a > 1e-6) addCut({ kind: 'arc', c: centre, n, r, u: dir3(at(a), centre), sweep: b - a });
    }
  };
  const circle = (centre: P3, n: P3, r: number) => arcAround(centre, n, unit(Math.abs(n[0]) < 0.9 ? cross([1, 0, 0], n) : cross([0, 1, 0], n)), r);
  // A face's own edges lying on the other surface are cuts of the other (as the general path has it).
  // Clip to a bounded NURBS revolution patch or cylinder seam window so multi-segment seams (e.g. 4-quadrant loft cones) receive partial cuts.
  const pushEdgeOn = (into: GFace, k: Curve3, useWindow: boolean) => {
    if (!AT_FIFTHS.every(u => offSurface(into, pointOf(k, u), tol) <= tol)) return;
    if (INNER_QUARTERS.every(u => locateInRegion(to2(into, pointOf(k, u)), into.region, curveSnapTol) === 'boundary')) return;
    const c2 = curve2(into, k, tol);
    into.cuts.push(useWindow ? intoWindow(into, c2, tol) : c2);
  };
  const pushClipped = (into: GFace, k: Curve3, spans: readonly [number, number][], useWindow: boolean, keepWhole: boolean, carrierRev: Revolution | null = null) => {
    const carrierLim = Math.max(4 * tol, 1e-5);
    for (const [a, b] of spans) {
      const p0 = pointOf(k, a), p1 = pointOf(k, b), pm = pointOf(k, (a + b) / 2);
      if (Math.max(dist(p1, p0), dist(pm, p0)) <= tol) continue;
      if (carrierRev && (revCarrierDist(carrierRev, pm) > carrierLim || revCarrierDist(carrierRev, p0) > carrierLim || revCarrierDist(carrierRev, p1) > carrierLim)) continue;
      pushEdgeOn(into, keepWhole && a <= 1e-12 && b >= 1 - 1e-12 ? k : part(k, a, b, p0, p1), useWindow);
    }
  };
  const edgesOn = (g: GFace, into: GFace) => {
    const rev = into.surf.kind === 'nurbs' ? into.surf.rev : null;
    const revList = rev?.patch ? [rev] : null;
    const pad2 = 2 * tol;
    for (const ring of regionRings(g.region)) for (const seg of ring) {
      const rawK = curve3Of(g, seg, tol);
      if (rawK.kind === 'line') {
        const p = rawK.p, q = rawK.q;
        if (Math.max(p[0], q[0]) < into.min[0] - pad2 || Math.min(p[0], q[0]) > into.max[0] + pad2
          || Math.max(p[1], q[1]) < into.min[1] - pad2 || Math.min(p[1], q[1]) > into.max[1] + pad2
          || Math.max(p[2], q[2]) < into.min[2] - pad2 || Math.min(p[2], q[2]) > into.max[2] + pad2) continue;
      }
      if (!revList && (fastEndpointSurelyOff(into, pointOf(rawK, 0), 3 * tol) || fastEndpointSurelyOff(into, pointOf(rawK, 1), 3 * tol))) continue;
      const k = exactly(rawK, tol);
      if (AT_FIFTHS.every(u => offSurface(into, pointOf(k, u), tol) <= tol)) {
        if (into.surf.kind === 'cylinder') {
          const spans = seamRanges(into, u => pointOf(k, u), 0, 1);
          if (spans.length > 1) pushClipped(into, k, spans, true, false);
          else pushEdgeOn(into, k, true);
          continue;
        }
        pushEdgeOn(into, k, false);
        continue;
      }
      if (revList) pushClipped(into, k, patchIntervals(revList, u => pointOf(k, u), 0, 1), false, true, revList[0]);
    }
  };
  const withPlane = (P: Plane, R: Revolution, frIn?: GFace): boolean => {
    const fr = frIn ?? (P === A ? fb : fa), fp = fr === fa ? fb : fa;
    const po0 = dot(P.n, P.o);
    const dMin0 = P.n[0] * (P.n[0] >= 0 ? fr.min[0] : fr.max[0]) + P.n[1] * (P.n[1] >= 0 ? fr.min[1] : fr.max[1]) + P.n[2] * (P.n[2] >= 0 ? fr.min[2] : fr.max[2]) - po0;
    const dMax0 = P.n[0] * (P.n[0] >= 0 ? fr.max[0] : fr.min[0]) + P.n[1] * (P.n[1] >= 0 ? fr.max[1] : fr.min[1]) + P.n[2] * (P.n[2] >= 0 ? fr.max[2] : fr.min[2]) - po0;
    if (dMin0 > tol || dMax0 < -tol) return true;
    const along = dot(P.n, R.a);
    const reach = R.profile.kind === 'line' ? Math.max(R.profile.p[0], R.profile.q[0], tol) : Math.max(R.profile.c[0] + R.profile.r, tol);
    if (Math.sqrt(Math.max(0, 1 - along * along)) * reach <= tol) {
      // Square to the axis: circles where the profile reaches the plane's height.
      const h0 = dotSub(P.o, R.c, R.a), pr = R.profile;
      // (A circle where the profile only touches the plane — a fillet's tangent edge — is no cut.)
      const rs = pr.kind === 'line' ? (Math.abs(pr.q[1] - pr.p[1]) < 1e-12 ? [] : [pr.p[0] + (pr.q[0] - pr.p[0]) * (h0 - pr.p[1]) / (pr.q[1] - pr.p[1])])
        : (() => { const dh = h0 - pr.c[1], w = pr.r * pr.r - dh * dh; return w <= 4 * tol * pr.r ? [] : [pr.c[0] - Math.sqrt(w), pr.c[0] + Math.sqrt(w)]; })();
      // A circle along the patch's own edge (its rim in the plane): that edge is the cut.
      if (rs.some(r => atProfileEdge(R, r, h0))) edgesOn(fr, fp);
      for (const r of rs) if (r > tol && !atProfileEdge(R, r, h0)) circle(addScaled(R.c, R.a, h0), R.a, r);
      return true;
    }
    const dAxis = dotSub(R.c, P.o, P.n);
    if (Math.abs(along) <= 1e-9 && Math.abs(dAxis) <= tol) {
      // Through the axis: the profile on the two meridians in the plane.
      const m0 = unitCross(R.a, P.n), pr = R.profile;
      // A meridian along a patch's own edge (a seam in the cutting plane) is left to the general path.
      const edgeAngle = (S: Surf) => { if (S.kind !== 'nurbs' || !S.rev?.patch) return false; const pa = S.rev.patch, th = (m: P3) => Math.atan2(dot(m, S.rev!.e2), dot(m, S.rev!.e1)), near = (x: number, y: number) => Math.abs(((x - y) % TWO_PI + 3 * Math.PI) % TWO_PI - Math.PI) < 1e-9; return [m0, neg(m0)].some(m => near(th(m), pa.th0) || near(th(m), pa.th0 + pa.span)); };
      if (edgeAngle(A) || edgeAngle(B)) return false;
      for (const m of [m0, neg(m0)]) {
        const pt = (rho: number, h: number): P3 => add(R.c, addScaled(scale(R.a, h), m, rho));
        if (pr.kind === 'line') { const at = (t: number) => pt(pr.p[0] + (pr.q[0] - pr.p[0]) * t, pr.p[1] + (pr.q[1] - pr.p[1]) * t); piece(at, -0.01, 1.01, (a, b) => ({ kind: 'line', p: at(a), q: at(b) })); }
        else {
          // The arc in the plane: about its centre, CCW about the normal m × a.
          arcAround(pt(pr.c[0], pr.c[1]), unitCross(m, R.a), m, pr.r);
        }
      }
      return true;
    }
    // A cone (a line profile) and any other plane: a conic, at angle θ the height where the ruling
    // meets the plane — n·(c + a h + e(θ)(ρ₀ + k h)) = d, linear in h.
    const pr = R.profile;
    if (pr.kind === 'line' && R.patch) {
      const dh = pr.q[1] - pr.p[1];
      if (Math.abs(dh) > 1e-12) {
        const k = (pr.q[0] - pr.p[0]) / dh, rho0 = pr.p[0] - k * pr.p[1], d = dot(P.n, P.o) - dot(P.n, R.c), na = dot(P.n, R.a);
        // Through the apex the plane meets the cone in rulings, not a curve in θ: the general path.
        if (Math.abs(k) > 1e-12 && Math.abs(dotSub(addScaled(R.c, R.a, -rho0 / k), P.o, P.n)) <= curveSnapTol) return false;
        // Parallel to the axis a cylinder's plane meets it in rulings too.
        if (Math.abs(k) <= 1e-12 && Math.abs(na) <= 1e-9) return false;
        const at = (th: number): P3 => {
          const e = addScaled(scale(R.e1, Math.cos(th)), R.e2, Math.sin(th)), ne = dot(P.n, e), den = na + k * ne;
          if (Math.abs(den) < 1e-12) return [Infinity, Infinity, Infinity];
          const h = (d - rho0 * ne) / den; return add(R.c, addScaled(scale(R.a, h), e, rho0 + k * h));
        };
        const th0 = R.patch.th0, th1 = th0 + R.patch.span;
        const loBound = th0 - 1e-9, hiBound = th1 + 1e-9;
        // Exact analytic θ-intervals where h(θ) lies on the cone frustum [hMin, hMax], so narrow
        // hyperbola branches near asymptotes (den = na + k·n·e(θ) ≈ 0) are never missed by grid sampling.
        const n1 = dot(P.n, R.e1), n2 = dot(P.n, R.e2), nPerp = Math.hypot(n1, n2);
        const hMin = Math.min(pr.p[1], pr.q[1]), hMax = Math.max(pr.p[1], pr.q[1]);
        // Keep hPad tight above floating-point rounding so out-of-frustum grazing tails past exact
        // rim roots are not clamped onto the rim and turned into hairline back-and-forth lenses.
        const hPad = Math.min(tol * 0.25, 1e-9 * Math.max(1, hMax - hMin));
        let spans: [number, number][];
        if (nPerp > 1e-12) {
          const alpha = Math.atan2(n2, n1);
          const breaks: number[] = [loBound, hiBound];
          const addCosRoots = (val: number) => {
            if (!Number.isFinite(val) || Math.abs(val) > 1 + 1e-12) return;
            const a = Math.acos(clamp(val, -1, 1));
            for (const raw of [alpha + a, alpha - a]) {
              let t = raw;
              while (t < loBound) t += TWO_PI;
              while (t > hiBound) t -= TWO_PI;
              if (t > loBound && t < hiBound) breaks.push(t);
              if (t + TWO_PI > loBound && t + TWO_PI < hiBound) breaks.push(t + TWO_PI);
            }
          };
          if (Math.abs(k) > 1e-12) addCosRoots(-na / (k * nPerp));
          for (const [rEnd, hEnd] of [pr.p, pr.q] as const) {
            if (rEnd > 1e-12) addCosRoots((d - na * hEnd) / (rEnd * nPerp));
          }
          breaks.sort((x, y) => x - y);
          const uniq: number[] = [breaks[0]];
          for (let i = 1; i < breaks.length; i++) if (breaks[i] - uniq[uniq.length - 1] > 1e-12) uniq.push(breaks[i]);
          spans = [];
          for (let i = 0; i + 1 < uniq.length; i++) {
            const l = uniq[i], r = uniq[i + 1], mid = 0.5 * (l + r);
            const ne = n1 * Math.cos(mid) + n2 * Math.sin(mid), den = na + k * ne;
            if (Math.abs(den) < 1e-12) continue;
            const hMid = (d - rho0 * ne) / den;
            const rhoMid = rho0 + k * hMid;
            if (hMid >= hMin - hPad && hMid <= hMax + hPad && rhoMid >= -hPad) {
              if (spans.length && l - spans[spans.length - 1][1] <= 1e-12) spans[spans.length - 1][1] = r;
              else spans.push([l, r]);
            }
          }
        } else {
          spans = onPatches(at, loBound, hiBound);
        }
        for (const [l, h] of spans)
          for (const [a, b] of overlaps(intervals(fa, { kind: 'param', at, lo: l, hi: h }, tol, true), intervals(fb, { kind: 'param', at, lo: l, hi: h }, tol, true)))
            if (dist(at(b), at(a)) > tol) addCut({ kind: 'param', at, t0: a, t1: b, exact: true });
        return true;
      }
    }
    // A sphere and any plane: a circle.
    if (R.profile.kind === 'arc' && Math.abs(R.profile.c[0]) <= tol) {
      const po = dot(P.n, P.o);
      const dMin = P.n[0] * (P.n[0] >= 0 ? fr.min[0] : fr.max[0]) + P.n[1] * (P.n[1] >= 0 ? fr.min[1] : fr.max[1]) + P.n[2] * (P.n[2] >= 0 ? fr.min[2] : fr.max[2]) - po;
      const dMax = P.n[0] * (P.n[0] >= 0 ? fr.max[0] : fr.min[0]) + P.n[1] * (P.n[1] >= 0 ? fr.max[1] : fr.min[1]) + P.n[2] * (P.n[2] >= 0 ? fr.max[2] : fr.min[2]) - po;
      if (dMin > tol || dMax < -tol) return true;
      const C = addScaled(R.c, R.a, R.profile.c[1]), d = dotSub(C, P.o, P.n), w = R.profile.r ** 2 - d * d;
      if (w > tol * tol) {
        if (dMin >= -tol || dMax <= tol) edgesOn(fr, fp);
        else circle(subScaled(C, P.n, d), P.n, Math.sqrt(w));
      }
      return true;
    }
    return false;
  };
  const RA = revOf(A), RB = revOf(B);
  const sphere = (R: Revolution | null) => R?.profile.kind === 'arc' && Math.abs(R.profile.c[0]) <= tol;
  state.sphereCylinderPair = (A.kind === 'cylinder' && sphere(RB)) || (B.kind === 'cylinder' && sphere(RA));
  if (A.kind === 'plane' && RB) return withPlane(A, RB);
  if (B.kind === 'plane' && RA) return withPlane(B, RA);
  // Exact analytic Sphere × Sphere (SO(3)-invariant): handles coincident hemispheres (#4310),
  // disjoint/nested/tangent spheres, and near-tangent/near-coincident transverse circles (#4302)
  // without falling back to general NURBS SSI marching.
  if (sphere(RA) && sphere(RB)) {
    const prA = RA!.profile as Extract<Revolution['profile'], { kind: 'arc' }>;
    const prB = RB!.profile as Extract<Revolution['profile'], { kind: 'arc' }>;
    const cA = addScaled(RA!.c, RA!.a, prA.c[1]);
    const cB = addScaled(RB!.c, RB!.a, prB.c[1]);
    const rA = prA.r, rB = prB.r;
    const diff = sub(cB, cA);
    const d = len(diff);
    if (d <= tol && Math.abs(rA - rB) <= tol) {
      // Coincident spheres (including opposite hemispheres meeting only along their meridian seam):
      // split only where one patch's boundary runs strictly inside the other patch.
      for (const [g, into] of [[fb, fa], [fa, fb]] as const) {
        for (const ring of regionRings(g.region)) {
          for (const seg of ring) {
            const k = curve3Of(g, seg, tol);
            if (!AT_TENTHS.every(u => offSurface(into, pointOf(k, u), tol) <= tol)) continue;
            if (INNER_QUARTERS.every(u => locateInRegion(to2(into, pointOf(k, u)), into.region, curveSnapTol) === 'boundary')) continue;
            into.cuts.push(curve2(into, k, tol));
          }
        }
      }
      return true;
    }
    if (d >= rA + rB - tol || d <= Math.abs(rA - rB) + tol) {
      if (surfaceTouches && d > tol && (Math.abs(d - (rA + rB)) <= tol || Math.abs(d - Math.abs(rA - rB)) <= tol)) {
        const dir = div3(diff, d);
        const sgn = d >= rA + rB - tol || rA >= rB ? 1 : -1;
        const touchPt = addScaled(cA, dir, sgn * rA);
        if (
          offSurface(fa, touchPt, curveSnapTol) <= curveSnapTol
          && offSurface(fb, touchPt, curveSnapTol) <= curveSnapTol
          && locateInRegion(to2(fa, touchPt), fa.region, curveSnapTol) !== 'out'
          && locateInRegion(to2(fb, touchPt), fb.region, curveSnapTol) !== 'out'
        ) {
          surfaceTouches.push({ x: touchPt, n: scale(dir, sgn) });
        }
      }
      return true;
    }
    const dir = div3(diff, d);
    const x = (d * d + rA * rA - rB * rB) / (2 * d);
    const r2 = rA * rA - x * x;
    if (r2 > tol * tol) {
      circle(addScaled(cA, dir, x), dir, Math.sqrt(r2));
    }
    return true;
  }
  if (RA && RB && len(cross(RA.a, RB.a)) <= 1e-12 && len(cross(sub(RB.c, RA.c), RA.a)) <= tol) {
    // Coaxial: circles where the profiles cross (B's profile in A's meridian coordinates).
    const flip = dot(RA.a, RB.a) < 0 ? -1 : 1, dh = dotSub(RB.c, RA.c, RA.a), mapB = (p: [number, number]): [number, number] => [p[0], dh + flip * p[1]];
    const pb = RB.profile.kind === 'line' ? { kind: 'line' as const, p: mapB(RB.profile.p), q: mapB(RB.profile.q) } : { kind: 'arc' as const, c: mapB(RB.profile.c), r: RB.profile.r };
    if (pb.kind === RA.profile.kind && (pb.kind === 'arc' ? Math.hypot(pb.c[0] - (RA.profile as typeof pb).c[0], pb.c[1] - (RA.profile as typeof pb).c[1]) <= tol && Math.abs(pb.r - (RA.profile as typeof pb).r) <= tol : false)) return false;
    const crossings = profileCrossings(RA.profile, pb, tol), edge = ([rho, h]: [number, number]) => atProfileEdge(RA, rho, h) || atProfileEdge(RB, rho, (h - dh) * flip);
    if (crossings.some(edge)) { edgesOn(fa, fb); edgesOn(fb, fa); }
    for (const c of crossings) if (!edge(c)) circle(addScaled(RA.c, RA.a, c[1]), RA.a, c[0]);
    return true;
  }
  // Exact analytic parallel-axis Cone × Cone / Cone × Cylinder intersection (#4387):
  // for any height h where both circular cross-sections intersect transversally (y²(h) > 0),
  // the two intersection branches are exact closed-form curves x(h) = (D² + rA² - rB²)/(2D),
  // y(h) = ±sqrt(rA² - x²) — avoiding SSI marching stall at micro-offsets dx ∈ [1e-4, 1e-2] mm.
  if (RA && RB && RA.profile.kind === 'line' && RB.profile.kind === 'line' && len(cross(RA.a, RB.a)) <= 1e-12) {
    const aAxis = RA.a, diffC = sub(RB.c, RA.c), dh = dot(diffC, aAxis), dPerp = subScaled(diffC, aAxis, dh), D = len(dPerp);
    if (D > tol) {
      const flip = dot(aAxis, RB.a) < 0 ? -1 : 1;
      const pA = RA.profile, pB = RB.profile;
      const hA0 = pA.p[1], hA1 = pA.q[1], hB0 = dh + flip * pB.p[1], hB1 = dh + flip * pB.q[1];
      if (Math.abs(hA1 - hA0) > 1e-12 && Math.abs(hB1 - hB0) > 1e-12) {
        const kA = (pA.q[0] - pA.p[0]) / (hA1 - hA0), rA0 = pA.p[0] - kA * hA0;
        const kB = (pB.q[0] - pB.p[0]) / (hB1 - hB0), rB0 = pB.p[0] - kB * hB0;
        const hLo = clamp(hB1, Math.min(hA0, hA1), hB0);
        const hHi = Math.min(Math.max(hA0, hA1), Math.max(hB0, hB1));
        if (hHi <= hLo + tol) return true;
        const y2At = (h: number) => {
          const ra = rA0 + kA * h, rb = rB0 + kB * h;
          if (ra <= tol || rb <= tol) return -1;
          const x = (D * D + ra * ra - rb * rb) / (2 * D);
          return ra * ra - x * x;
        };
        const y2Lo = y2At(hLo), y2Hi = y2At(hHi);
        const minY2 = (10 * tol) * (10 * tol);
        if (y2Lo > minY2 && y2Hi > minY2) {
          const ux = div3(dPerp, D), uy = cross(aAxis, ux);
          const padH = 1e-7 * Math.max(1, hHi - hLo);
          for (const sgn of [-1, 1] as const) {
            const at = (h: number): P3 => {
              const ra = rA0 + kA * h, rb = rB0 + kB * h;
              const x = (D * D + ra * ra - rb * rb) / (2 * D);
              const y = sgn * Math.sqrt(Math.max(0, ra * ra - x * x));
              return add(RA.c, add(scale(aAxis, h), addScaled(scale(ux, x), uy, y)));
            };
            piece(at, hLo - padH, hHi + padH, (t0, t1) => ({ kind: 'param', at, t0, t1, exact: true }));
          }
          return true;
        }
      }
    }
  }
  // Exact analytic crossing equal-cone × equal-cone (SE(3)-invariant): when two cones share the
  // same half-angle and their axes meet at O at equal distance from their apices, their intersection
  // factors exactly into the meridian plane v·(p−O)=0 (two rulings) and the transverse plane
  // u·(p−O) = −hO·sin²α / cos φ (one conic), eliminating SSI marching stalls at tiny tilts (< 0.05°).
  if (RA && RB && RA.profile.kind === 'line' && RB.profile.kind === 'line' && len(cross(RA.a, RB.a)) > 1e-12) {
    const pA = RA.profile, pB = RB.profile;
    const dhA = pA.q[1] - pA.p[1], dhB = pB.q[1] - pB.p[1];
    if (Math.abs(dhA) > 1e-12 && Math.abs(dhB) > 1e-12) {
      const rawKA = (pA.q[0] - pA.p[0]) / dhA, rawKB = (pB.q[0] - pB.p[0]) / dhB;
      if (Math.abs(rawKA) > 1e-12 && Math.abs(rawKB) > 1e-12) {
        const sA = rawKA > 0 ? 1 : -1, sB = rawKB > 0 ? 1 : -1;
        const aA = sA > 0 ? RA.a : neg(RA.a), aB = sB > 0 ? RB.a : neg(RB.a);
        const kA = sA * rawKA, kB = sB * rawKB;
        const scaleR = Math.max(1, pA.p[0], pA.q[0], pB.p[0], pB.q[0]);
        const slopeTol = Math.min(1e-6, tol / Math.max(1, Math.abs(dhA), Math.abs(dhB)));
        const mitreTol = Math.min(tol * 1e-2, Math.max(1e-11 * scaleR, (tol * tol) / Math.max(1e-6, 2 * scaleR)));
        const sumA = add(aA, aB), diffA = sub(aB, aA), wRaw = cross(aA, aB);
        const sumSq = lenSq(sumA), diffSq = lenSq(diffA), wLen = len(wRaw);
        if (Math.abs(kA - kB) <= slopeTol && wLen > 1e-12 && sumSq > 1e-24 && diffSq > 1e-24) {
          const hA0 = sA * pA.p[1];
          const vA = addScaled(RA.c, aA, hA0 - pA.p[0] / kA);
          const vB = addScaled(RB.c, aB, sB * pB.p[1] - pB.p[0] / kB);
          const dv = sub(vB, vA), w = div3(wRaw, wLen);
          // Cancellation-free axis-intersection solve in the (sumA, diffA, w) basis (avoids 1 − kDot² loss at tiny tilts).
          const skewGap = Math.abs(dot(dv, w));
          const saDiff = (2 * dot(dv, sumA)) / sumSq;
          const saSum = (-2 * dot(dv, diffA)) / diffSq;
          const sa = 0.5 * (saSum + saDiff), sb = 0.5 * (saSum - saDiff);
          if (skewGap <= mitreTol && Math.abs(saDiff) <= mitreTol) {
            const O = addScaled(vA, aA, sa), u = unit(sumA), v = unit(diffA);
            const hO = 0.5 * (sa + sb);
            if (Math.abs(hO) > tol) {
              const kAvg = 0.5 * (kA + kB), cosPhi = Math.sqrt(Math.max(0, 0.25 * sumSq));
              const dPlane = -hO * (kAvg * kAvg / (1 + kAvg * kAvg)) / cosPhi;
              // Both factor planes (meridian v·(p−O)=0 and transverse u·(p−O)=dPlane) cut exact conics on RA.
              withPlane({ kind: 'plane', o: O, n: v, e1: u, e2: div3(wRaw, wLen) }, RA, fa);
              withPlane({ kind: 'plane', o: addScaled(O, u, dPlane), n: u, e1: v, e2: unitCross(u, v) }, RA, fa);
              return true;
            }
          }
        }
      }
    }
  }
  // A sphere is rotationally symmetric about every axis through its centre: when a cylinder's axis
  // passes through the sphere's centre, their intersection is empty (rc > rs), a tangent great circle
  // (rc ≈ rs, e.g. corner sphere tangent to fillet cylinders), or two parallel circles (rc < rs).
  if (state.sphereCylinderPair) {
    const sphFace = A.kind === 'cylinder' ? fb : fa;
    const cylFace = A.kind === 'cylinder' ? fa : fb;
    const sphRev = A.kind === 'cylinder' ? RB! : RA!;
    const cylSurf = cylFace.surf as Cylinder;
    const sphPr = sphRev.profile as Extract<Revolution['profile'], { kind: 'arc' }>;
    const sphC = addScaled(sphRev.c, sphRev.a, sphPr.c[1]);
    const sphR = sphPr.r;
    if (len(cross(sub(sphC, cylSurf.c), cylSurf.a)) <= tol) {
      if (cylSurf.r > sphR + tol) return true;
      if (Math.abs(cylSurf.r - sphR) <= tol) {
        const beforeA = fa.cuts.length, beforeB = fb.cuts.length;
        edgesOn(sphFace, cylFace);
        edgesOn(cylFace, sphFace);
        // The tangent great circle lies in the plane through sphC normal to cylSurf.a. If the
        // cylinder's tight AABB stays on one side of that plane, the circle cannot enter its
        // strict interior — boundary edges (already handled by edgesOn) are the only contacts.
        const ca = cylSurf.a, eq = dot(ca, sphC);
        const cMin = ca[0] * (ca[0] >= 0 ? cylFace.min[0] : cylFace.max[0]) + ca[1] * (ca[1] >= 0 ? cylFace.min[1] : cylFace.max[1]) + ca[2] * (ca[2] >= 0 ? cylFace.min[2] : cylFace.max[2]) - eq;
        const cMax = ca[0] * (ca[0] >= 0 ? cylFace.max[0] : cylFace.min[0]) + ca[1] * (ca[1] >= 0 ? cylFace.max[1] : cylFace.min[1]) + ca[2] * (ca[2] >= 0 ? cylFace.max[2] : cylFace.min[2]) - eq;
        if (cMin < -tol && cMax > tol && fa.cuts.length === beforeA && fb.cuts.length === beforeB) circle(sphC, cylSurf.a, sphR);
        return true;
      }
      const dh = Math.sqrt(Math.max(0, sphR * sphR - cylSurf.r * cylSurf.r));
      if (dh > tol) {
        circle(addScaled(sphC, cylSurf.a, dh), cylSurf.a, cylSurf.r);
        circle(addScaled(sphC, cylSurf.a, -dh), cylSurf.a, cylSurf.r);
        return true;
      }
    } else {
      // Non-coaxial sphere × cylinder: exact closed-form parameterization (including near-tangent Viviani band).
      const ca = cylSurf.a, cr = cylSurf.r;
      const proj = addScaled(cylSurf.c, ca, dotSub(sphC, cylSurf.c, ca));
      const off = sub(sphC, proj), d = len(off);
      const e1 = div3(off, d), e2 = cross(ca, e1);
      const dMin = Math.abs(d - cr), dMax = d + cr;
      const epsTang = 1e-10 * sphR;
      if (dMin > sphR + tol) return true;
      if (Math.abs(dMin - sphR) <= epsTang) return true; // external single-point tangency
      const emitCurve = (at: (t: number) => P3, lo: number, hi: number) =>
        piece(at, lo, hi, (a, b) => ({ kind: 'param', at, t0: a, t1: b }));
      // Octave splits near a tight bend (at 0) and/or near a sphere pole approach (at T) keep speed ratio <= 8 per piece.
      const octaveStops = (T: number, alphaStart: number, alphaEnd: number): number[] => {
        const pts = new Set<number>([0, T]);
        if (alphaStart > 0 && alphaStart < 0.05 * T) {
          for (let w = 8 * alphaStart; w < 0.25 * T; w *= 8) pts.add(w);
        }
        if (alphaEnd > 0 && alphaEnd < 0.05 * T) {
          for (let w = 8 * alphaEnd; w < 0.25 * T; w *= 8) pts.add(T - w);
        }
        return [...pts].sort((a, b) => a - b);
      };
      const twoSqrtDR = 2 * Math.sqrt(d * cr);
      // Check whether the curve approaches a sphere pole at θ = 0 (dist from pole <= 0.05 * sphR).
      let poleNear0 = Infinity;
      let poleNear0Neg = Infinity;
      if (sphFace.surf.kind === 'nurbs') {
        const zRad = Math.sqrt(Math.max(0, sphR * sphR - dMin * dMin));
        const pPos = add(proj, addScaled(scale(e1, cr), ca, zRad));
        const pNeg = add(proj, addScaled(scale(e1, cr), ca, -zRad));
        for (let pi = 0; pi < sphFace.surf.poles.length; pi++) {
          const pt = sphFace.surf.poles[pi].point;
          const d0 = dist(pt, pPos);
          if (d0 < poleNear0) poleNear0 = d0;
          const d1 = dist(pt, pNeg);
          if (d1 < poleNear0Neg) poleNear0Neg = d1;
        }
      }
      const poleAlpha = Math.min(poleNear0, poleNear0Neg) < 0.05 * sphR
        ? Math.max(1e-7, Math.min(poleNear0, poleNear0Neg) / Math.max(cr, 1e-6))
        : 0;
      if (dMax < sphR - epsTang) {
        // Cylinder strictly inside sphere: two smooth closed loops z = ±h(θ).
        const eps = (sphR - dMax) * (sphR + dMax);
        const alpha = Math.sqrt(eps / (d * cr));
        const stops = octaveStops(Math.PI, alpha, poleAlpha);
        for (const sgnZ of [-1, 1] as const) {
          for (const sgnY of [-1, 1] as const) {
            const at = (delta: number): P3 => {
              const th = sgnY * (Math.PI - delta);
              const sHalf = Math.sin(delta / 2);
              const z = sgnZ * Math.sqrt(Math.max(0, eps + 4 * d * cr * sHalf * sHalf));
              return add(proj, addScaled(addScaled(scale(e1, cr * Math.cos(th)), e2, cr * Math.sin(th)), ca, z));
            };
            for (let i = 0; i + 1 < stops.length; i++) emitCurve(at, stops[i], stops[i + 1]);
          }
        }
        return true;
      }
      if (Math.abs(dMax - sphR) <= epsTang) {
        // Exact Viviani figure-8 tangency at T = proj − r·e1 (θ = π, z = 0).
        const touchPt = subScaled(proj, e1, cr);
        if (touched) touched.push(touchPt);
        const vivAt = (phi: number): P3 => {
          const th = 2 * phi;
          const z = twoSqrtDR * Math.cos(phi);
          return add(proj, addScaled(addScaled(scale(e1, cr * Math.cos(th)), e2, cr * Math.sin(th)), ca, z));
        };
        emitCurve(vivAt, -Math.PI / 2, 0);
        emitCurve(vivAt, 0, Math.PI / 2);
        emitCurve(vivAt, Math.PI / 2, Math.PI);
        emitCurve(vivAt, Math.PI, 1.5 * Math.PI);
        return true;
      }
      // Cylinder penetrates sphere equator: one smooth closed loop via singularity-free elliptic-angle φ ∈ [−π, π].
      const kp2 = Math.max(0, (dMax - sphR) * (dMax + sphR) / (4 * d * cr));
      const k2 = Math.max(0, (sphR - dMin) * (sphR + dMin) / (4 * d * cr));
      const k = Math.sqrt(k2), kp = Math.sqrt(kp2);
      const halfPi = Math.PI / 2;
      const stops = octaveStops(halfPi, kp, poleAlpha);
      const ptPhi = (phi: number): P3 => {
        const sp = Math.sin(phi), cp = Math.cos(phi);
        const sHalf = k * sp;
        const cHalf = Math.sqrt(Math.max(0, kp2 + k2 * cp * cp));
        const cosTh = 1 - 2 * sHalf * sHalf;
        const sinTh = 2 * sHalf * cHalf;
        const z = twoSqrtDR * k * cp;
        return add(proj, addScaled(addScaled(scale(e1, cr * cosTh), e2, cr * sinTh), ca, z));
      };
      for (const [phiCenter, dir] of [[-halfPi, -1], [-halfPi, 1], [halfPi, -1], [halfPi, 1]] as const) {
        const at = (delta: number): P3 => ptPhi(phiCenter + dir * delta);
        for (let i = 0; i + 1 < stops.length; i++) emitCurve(at, stops[i], stops[i + 1]);
      }
      return true;
    }
  }
  return false;
}

export function cutPair(fa: GFace, fb: GFace, tol: number, span: number, touching = false, touched: P3[] | null = null, surfaceTouches: { x: P3; n: P3 }[] | null = null): void {
  throwIfCancelled();
  _lastCutPairUsedMarch = false;
  const tols = booleanTolerancesFromBase(tol);
  const { curveSnapTol, marchStepMinTol, marchTol, broadPhasePadTol } = tols;
  // (Faces the caller says meet only along edges of one lying on the other — a fillet tool's contacts with the faces it
  // rounds, D89 — are cut there, and nothing is computed: their contact is tangent or along a face's own boundary.)
  if (touching) {
    // (As the edges are: made exact arcs, neighbouring pieces' ends would move apart by their fit. An edge shared by
    // two contact faces — the fillet and its wall — is one cut: two copies of a curve would cross all along it.)
    for (const [f, g] of [[fa, fb], [fb, fa]] as const) {
      const edgeCurves3 = collectFaceEdgeCurves3(f, tol);
      for (let ei = 0; ei < edgeCurves3.length; ei++) {
        const k = edgeCurves3[ei], key = (k.kind === 'param' && k.src) || null, seen = contactCuts.get(g) ?? new Set<unknown>();
        if (key && seen.has(key)) continue;
        const finite = k.kind === 'param' && k.src ? g.finiteContacts?.get(k.src) : undefined;
        if (finite && k.kind === 'param') {
          let added = false, clipped = false;
          for (const [a, b] of finite.ranges) {
            const lo = clamp(k.t1, a, k.t0), hi = Math.min(Math.max(k.t0, k.t1), b);
            if (!(hi > lo)) continue;
            const piece = { ...k, t0: k.t1 > k.t0 ? lo : hi, t1: k.t1 > k.t0 ? hi : lo };
            if (dist(startOf(piece), endOf(piece)) <= tol) continue;
            g.cuts.push(curve2(g, piece, tol)); added = true;
            clipped ||= lo > Math.min(k.t0, k.t1) || hi < Math.max(k.t0, k.t1);
          }
          if (key && added) { seen.add(key); contactCuts.set(g, seen); }
          if (clipped) for (const owner of finite.owners) g.clippedContactOwners?.add(owner);
          continue;
        }
        let cutK: Curve3 = k;
        if (!AT_FIFTHS.every(u => offSurface(g, pointOf(k, u), tol) <= tol)) {
          if (g.surf.kind !== 'nurbs') continue;
          const spanOn = onSurfaceSpan(k, g, tol);
          if (!spanOn) continue;
          cutK = subCurve3(k, spanOn[0], spanOn[1]);
        }
        const c2 = curve2(g, cutK, tol);
        if (g.surf.kind === 'plane' && INNER_3.every(u => locateInRegion(segAtAny(c2, u), g.region, curveSnapTol) === 'out')) {
          // A contact can cross a planar trim near the end of a loft patch, beyond all the interior samples.
          // Check its intervals before dropping it. The arrangement takes the whole cut and clips it to the face.
          const overlapsFace = intervals(g, { kind: 'param', at: u => pointOf(cutK, u), lo: 0, hi: 1 }, tol);
          if (!overlapsFace.length) continue;
        }
        g.cuts.push(c2); if (key) { seen.add(key); contactCuts.set(g, seen); }
      }
    }
    return;
  }
  const pairState = { sphereCylinderPair: false };
  const addCut = (k: Curve3): void => {
    // (A traced curve through a pole of either face — Viviani's curve through a ball's poles — is cut there: on the pole's
    // surface its two halves arrive at the pole's side of the domain at two places, and one curve across it left the face
    // with no region at all. L4 fuzz 110, D235.)
    if (k.kind === 'param') { const tp = throughPole(k, fa, fb, tols); if (tp !== null) { addCut({ ...k, t1: tp }); addCut({ ...k, t0: tp }); return; } }
    fa.cuts.push(curve2(fa, k, tol)); fb.cuts.push(curve2(fb, k, tol));
    if (pairState.sphereCylinderPair) {
      fa.sphereCylinderCut = true;
      fb.sphereCylinderCut = true;
    }
  };
  // (Each probe on fa first: where it misses fa, fb's search — on a cylinder, its seam scan — is skipped; the overlap is empty either way.)
  const lineCuts = (p: P3, d: P3) => {
    const ia = intervals(fa, { kind: 'line', p, d, lo: -span, hi: span }, tol); if (!ia.length) return;
    for (const [lo, hi] of overlaps(ia, intervals(fb, { kind: 'line', p, d, lo: -span, hi: span }, tol)))
      if ((hi - lo) * len(d) > tol) addCut({ kind: 'line', p: addScaled(p, d, lo), q: addScaled(p, d, hi) });
  };
  const circleCuts = (c: P3, n: P3, e1: P3, r: number, lo: number) => {
    const k = { kind: 'circle' as const, c, n, e1, r, lo }, ia = intervals(fa, k, tol); if (!ia.length) return;
    for (const [a, b] of overlaps(ia, intervals(fb, k, tol))) if ((b - a) * r > tol) {
      const e2 = cross(n, e1), u = unit(addScaled(scale(e1, Math.cos(a)), e2, Math.sin(a)));
      addCut({ kind: 'arc', c, n, r, u, sweep: b - a });
    }
  };
  const paramCuts = (at: (t: number) => P3, lo: number, hi: number, march = false) => {
    const ia = intervals(fa, { kind: 'param', at, lo, hi }, tol); if (!ia.length) return;
    for (const [a, b] of overlaps(ia, intervals(fb, { kind: 'param', at, lo, hi }, tol)))
      if (dist(at(b), at(a)) > tol || b - a > 1e-6 * (hi - lo)) {
        if (march && A.kind === 'nurbs' && B.kind === 'nurbs') {
          fa.tracedGeneralPair = true;
          fb.tracedGeneralPair = true;
        }
        if (march) {
          const snap = (A.kind === 'plane' || B.kind === 'plane') ? snapEndsWithMoves(fa, fb, at, a, b, tols) : { k: { kind: 'param' as const, at, t0: a, t1: b }, m0: ZERO3, m1: ZERO3 };
          // Keep legacy fitPieces rim subdivision on revolution-vs-plane/nurbs cuts (e.g. `bindHalfRingIntersection`
          // and torus-fillet miters), while packing revolution-vs-cylinder intersections (e.g. torus×cylinder) into
          // compact G¹ cubic B-splines to avoid 14x edge fragmentation (#5923).
          const keepLegacyRev = ((A.kind === 'nurbs' && Boolean(A.rev)) && B.kind !== 'cylinder')
            || ((B.kind === 'nurbs' && Boolean(B.rev)) && A.kind !== 'cylinder');
          addCut(keepLegacyRev ? snap.k : packMarchedChainCut(snap.k, at, a, b, snap.m0, snap.m1, tols));
        } else {
          addCut({ kind: 'param', at, t0: a, t1: b });
        }
      }
  };
  const same = (g: GFace, into: GFace) => { for (const ring of regionRings(g.region)) for (const seg of ring) into.cuts.push(curve2(into, curve3Of(g, seg, tol), tol)); };
  const A = fa.surf, B = fb.surf;
  // Exact convex-hull plane-slab vs trimmed planar region cull: for a rational NURBS surface of
  // degree (p, q) with strictly positive weights, every surface point lies inside the convex hull
  // of one of its local (p+1) x (q+1) active control-point blocks. If every block's plane-slab
  // 2D bounding box contains no vertex of `planeFace.region`, crosses none of its boundary
  // segments, and its center lies outside `planeFace.region`, then by the Jordan curve theorem
  // the two trimmed faces are strictly disjoint and marching can be skipped without approximation.
  const planeSlabClearOfRegion = (planeFace: GFace, nurbs: Nurbs): boolean => {
    if (planeFace.surf.kind !== 'plane') return false;
    const pl = planeFace.surf;
    const S = nurbs.S;
    const cps = S.controlPoints, ws = S.weights;
    const nU = cps.length, nV = cps[0]?.length ?? 0;
    const pDeg = S.degreeU, qDeg = S.degreeV;
    if (nU <= pDeg || nV <= qDeg) return false;
    const slabTol = Math.max(broadPhasePadTol, tol);
    const ds = new Float64Array(nU * nV);
    for (let i = 0; i < nU; i++) {
      const row = cps[i], wRow = ws?.[i];
      for (let j = 0; j < nV; j++) {
        if (wRow && (!Number.isFinite(wRow[j]) || !(wRow[j] > 0))) return false;
        const pt = row[j];
        const d = (pt[0] - pl.o[0]) * pl.n[0] + (pt[1] - pl.o[1]) * pl.n[1] + (pt[2] - pl.o[2]) * pl.n[2];
        if (!Number.isFinite(d)) return false;
        ds[i * nV + j] = d;
      }
    }
    const pad = Math.max(curveSnapTol, tol) * 2;
    const rings = regionRings(planeFace.region);
    const segList: CurveSegment2[] = [];
    for (let ri = 0; ri < rings.length; ri++) {
      const ring = rings[ri];
      for (let si = 0; si < ring.length; si++) segList.push(ring[si]);
    }
    const nSegs = segList.length;
    const segBoxes = new Float64Array(nSegs * 4);
    const segP0 = new Float64Array(nSegs * 2);
    const sb = new Float64Array(4);
    let rMinU = Infinity, rMaxU = -Infinity, rMinV = Infinity, rMaxV = -Infinity;
    for (let si = 0; si < nSegs; si++) {
      const seg = segList[si];
      boxInto(seg, sb);
      const b4 = si * 4;
      segBoxes[b4] = sb[0]; segBoxes[b4 + 1] = sb[1]; segBoxes[b4 + 2] = sb[2]; segBoxes[b4 + 3] = sb[3];
      if (sb[0] < rMinU) rMinU = sb[0]; if (sb[1] < rMinV) rMinV = sb[1];
      if (sb[2] > rMaxU) rMaxU = sb[2]; if (sb[3] > rMaxV) rMaxV = sb[3];
      const p0 = segAtAny(seg, 0);
      segP0[si * 2] = p0[0]; segP0[si * 2 + 1] = p0[1];
    }
    const negPts: P3[] = [], negD: number[] = [], inPts: P3[] = [], inD: number[] = [], posPts: P3[] = [], posD: number[] = [];
    for (let i0 = 0; i0 <= nU - 1 - pDeg; i0++) {
      for (let j0 = 0; j0 <= nV - 1 - qDeg; j0++) {
        negPts.length = 0; negD.length = 0; inPts.length = 0; inD.length = 0; posPts.length = 0; posD.length = 0;
        let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
        let nonFinite = false;
        const addPt = (x: number, y: number, z: number) => {
          const dx = x - pl.o[0], dy = y - pl.o[1], dz = z - pl.o[2];
          const u = dx * pl.e1[0] + dy * pl.e1[1] + dz * pl.e1[2];
          const v = dx * pl.e2[0] + dy * pl.e2[1] + dz * pl.e2[2];
          if (!Number.isFinite(u) || !Number.isFinite(v)) { nonFinite = true; return; }
          if (u < u0) u0 = u; if (u > u1) u1 = u;
          if (v < v0) v0 = v; if (v > v1) v1 = v;
        };
        for (let i = i0; i <= i0 + pDeg; i++) {
          const row = cps[i];
          for (let j = j0; j <= j0 + qDeg; j++) {
            const d = ds[i * nV + j], pt = row[j];
            if (d < -slabTol) { negPts.push(pt); negD.push(d); }
            else if (d > slabTol) { posPts.push(pt); posD.push(d); }
            else { inPts.push(pt); inD.push(d); addPt(pt[0], pt[1], pt[2]); }
          }
        }
        if (negPts.length * posPts.length + negPts.length * inPts.length + inPts.length * posPts.length > 256) return false;
        // Exact vertices of conv(V_- ∪ V_0 ∪ V_+) ∩ {|d| <= slabTol}:
        // V_0 (already added above), V_- × V_+ at d = ±slabTol, V_- × V_0 at d = -slabTol, V_0 × V_+ at d = +slabTol.
        for (let aIdx = 0; aIdx < negPts.length; aIdx++) {
          const a = negPts[aIdx], da = negD[aIdx];
          for (let bIdx = 0; bIdx < posPts.length; bIdx++) {
            const b = posPts[bIdx], db = posD[bIdx], denom = db - da;
            if (!(denom > 0)) continue;
            const tLo = (-slabTol - da) / denom, tHi = (slabTol - da) / denom;
            addPt(a[0] + tLo * (b[0] - a[0]), a[1] + tLo * (b[1] - a[1]), a[2] + tLo * (b[2] - a[2]));
            addPt(a[0] + tHi * (b[0] - a[0]), a[1] + tHi * (b[1] - a[1]), a[2] + tHi * (b[2] - a[2]));
          }
          for (let cIdx = 0; cIdx < inPts.length; cIdx++) {
            const c = inPts[cIdx], dc = inD[cIdx], denom = dc - da;
            if (!(denom > 0)) continue;
            const tLo = (-slabTol - da) / denom;
            addPt(a[0] + tLo * (c[0] - a[0]), a[1] + tLo * (c[1] - a[1]), a[2] + tLo * (c[2] - a[2]));
          }
        }
        for (let cIdx = 0; cIdx < inPts.length; cIdx++) {
          const c = inPts[cIdx], dc = inD[cIdx];
          for (let bIdx = 0; bIdx < posPts.length; bIdx++) {
            const b = posPts[bIdx], db = posD[bIdx], denom = db - dc;
            if (!(denom > 0)) continue;
            const tHi = (slabTol - dc) / denom;
            addPt(c[0] + tHi * (b[0] - c[0]), c[1] + tHi * (b[1] - c[1]), c[2] + tHi * (b[2] - c[2]));
          }
        }
        if (nonFinite) return false;
        if (!Number.isFinite(u0)) continue;
        u0 -= pad; u1 += pad; v0 -= pad; v1 += pad;
        if (u1 < rMinU || u0 > rMaxU || v1 < rMinV || v0 > rMaxV) continue;
        const edges: CurveSegment2[] = [
          lineSeg2([u0, v0], [u1, v0]),
          lineSeg2([u1, v0], [u1, v1]),
          lineSeg2([u1, v1], [u0, v1]),
          lineSeg2([u0, v1], [u0, v0]),
        ];
        for (let si = 0; si < nSegs; si++) {
          const b4 = si * 4;
          if (segBoxes[b4 + 2] < u0 || segBoxes[b4] > u1 || segBoxes[b4 + 3] < v0 || segBoxes[b4 + 1] > v1) continue;
          const p0x = segP0[si * 2], p0y = segP0[si * 2 + 1];
          if (p0x >= u0 && p0x <= u1 && p0y >= v0 && p0y <= v1) return false;
          const seg = segList[si];
          for (let ei = 0; ei < 4; ei++) {
            if (intersectSegments(edges[ei], seg, curveSnapTol).length > 0) return false;
          }
        }
        if (locateInRegion([(u0 + u1) * 0.5, (v0 + v1) * 0.5], planeFace.region, curveSnapTol) !== 'out') return false;
      }
    }
    return true;
  };
  // General surfaces (and degenerate cylinder pairs): march the intersection over both faces' domain
  // boxes, then clip as any curve.
  const march = (): void => {
    _lastCutPairUsedMarch = true;
    // (Broad phase: a patch whose control points keep clear of the other surface — a plane, or the infinite cylinder —
    // by broadPhasePadTol lies clear of it (the patch lies in their hull), so nothing here can find a point on both: no
    // edge on the other surface, no seed, no traced chain. The march is skipped.)
    if ((A.kind === 'nurbs' && B.kind !== 'nurbs' && patchClearOf(A, B, broadPhasePadTol)) || (B.kind === 'nurbs' && A.kind !== 'nurbs' && patchClearOf(B, A, broadPhasePadTol)) || (A.kind === 'nurbs' && B.kind === 'nurbs' && nurbsHullsSeparated(A, B, broadPhasePadTol))) return;
    if ((A.kind === 'nurbs' && B.kind === 'cylinder' && (patchClearOfCylinderFace(A, fb, broadPhasePadTol) || cylRegionClearOfBox(fb, fa, broadPhasePadTol, curveSnapTol))) || (B.kind === 'nurbs' && A.kind === 'cylinder' && (patchClearOfCylinderFace(B, fa, broadPhasePadTol) || cylRegionClearOfBox(fa, fb, broadPhasePadTol, curveSnapTol)))) return;
    if ((A.kind === 'plane' && B.kind === 'nurbs' && planeSlabClearOfRegion(fa, B)) || (B.kind === 'plane' && A.kind === 'nurbs' && planeSlabClearOfRegion(fb, A))) return;
    const box = (f: GFace): [XY, XY] => { const kept = marchBoxes.get(f); if (kept) return kept; const xs: number[] = [], ys: number[] = [];
      for (const ring of regionRings(f.region)) for (const g of ring) for (let i = 0; i <= 8; i++) { const q = segAtAny(g, i / 8); xs.push(q[0]); ys.push(q[1]); }
      const minX = minOf(xs), maxX = maxOf(xs), minY = minOf(ys), maxY = maxOf(ys);
      const mx = (maxX - minX) * 0.02 + tol, my = (maxY - minY) * 0.02 + tol;
      const lo: XY = [minX - mx, minY - my], hi: XY = [maxX + mx, maxY + my], s = f.surf;
      // A patch ends at its domain: the march stops exactly there (its boundary is the face's edge).
      if (s.kind === 'nurbs') { const u0 = s.U[0] * s.ku, u1 = s.U[1] * s.ku, v0 = s.V[0] * s.kv, v1 = s.V[1] * s.kv;
        lo[0] = clamp(u1, lo[0], u0); hi[0] = Math.min(hi[0], Math.max(u0, u1)); lo[1] = clamp(v1, lo[1], v0); hi[1] = Math.min(hi[1], Math.max(v0, v1)); }
      const made: [XY, XY] = [lo, hi]; marchBoxes.set(f, made); return made; };
    const diag = Math.min(dist(fa.max, fa.min), dist(fb.max, fb.min));
    // Two general faces on one surface (a torus and its copy turned about its axis, or a sub-patch sitting
    // inside a larger coincident NURBS face) meet everywhere they overlap: each face's boundary, where it
    // runs inside the other face, cuts that face; nothing is marched.
    if (A.kind === 'nurbs' && B.kind === 'nurbs') {
      // Returns -1 if any interior projection onto g disagrees (> tol); otherwise count of interior hits
      // (with a 2D non-collinearity check when >= 3 hits are found so a 1D tangent line is never treated as 2D overlap).
      const overlapOn = (f: GFace, gFace: GFace, g: Nurbs): { status: number; spread2d: boolean } => {
        const [lo, hi] = box(f);
        const gMin = gFace.min, gMax = gFace.max;
        const hits: P3[] = [];
        for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) {
          const x = to3(f, [lo[0] + (hi[0] - lo[0]) * (i + 0.5) / 5, lo[1] + (hi[1] - lo[1]) * (j + 0.5) / 5]);
          if (x[0] < gMin[0] - tol || x[0] > gMax[0] + tol || x[1] < gMin[1] - tol || x[1] > gMax[1] + tol || x[2] < gMin[2] - tol || x[2] > gMax[2] + tol) continue;
          const q = nurbsParam(g, x);
          const inner = q[0] > g.U[0] + 1e-9 * (g.U[1] - g.U[0]) && q[0] < g.U[1] - 1e-9 * (g.U[1] - g.U[0]) && q[1] > g.V[0] + 1e-9 * (g.V[1] - g.V[0]) && q[1] < g.V[1] - 1e-9 * (g.V[1] - g.V[0]);
          if (!inner) continue;
          if (dist(g.ev(q[0], q[1]), x) > tol) return { status: -1, spread2d: false };
          hits.push(x);
        }
        let spread2d = false;
        if (hits.length >= 3) {
          const p0 = hits[0], minArea2 = Math.max(1e-12, 100 * tol * tol);
          for (let i = 1; i < hits.length - 1 && !spread2d; i++) {
            const e1 = sub(hits[i], p0);
            for (let j = i + 1; j < hits.length; j++) {
              const a2 = cross(e1, sub(hits[j], p0));
              if (lenSq(a2) > minArea2) { spread2d = true; break; }
            }
          }
        }
        return { status: hits.length, spread2d };
      };
      const oAB = overlapOn(fa, fb, B);
      const oBA = oAB.status >= 0 ? overlapOn(fb, fa, A) : { status: -1, spread2d: false };
      const coincident = (oAB.status > 0 && oBA.status > 0)
        || (oAB.status >= 0 && oBA.status >= 0 && (oAB.spread2d || oBA.spread2d));
      if (coincident) {
        for (const [g, into] of [[fb, fa], [fa, fb]] as const) for (const ring of regionRings(g.region)) for (const seg of ring) {
          // (A boundary only partly on it, or along that face's own boundary, adds nothing.)
          const k = curve3Of(g, seg, tol);
          if (!AT_TENTHS.every(u => offSurface(into, pointOf(k, u), tol) <= tol)) continue;
          if (INNER_QUARTERS.every(u => locateInRegion(to2(into, pointOf(k, u)), into.region, curveSnapTol) === 'boundary')) continue;
          into.cuts.push(curve2(into, k, tol));
        }
        return;
      }
    }
    // An edge of a general face lying on the other surface (a seam in a cutting plane) is part of the
    // intersection as it is: a cut of the other face; the march then skips seeds on it.
    // Also handle a planar face edge lying on a NURBS face (e.g. flat-to-curved SubD seam, #6400),
    // and deduplicate identical cuts per target face using endpoints and interior samples.
    const along: Curve3[] = [];
    const alongA: Curve3[] = [], alongB: Curve3[] = [];
    for (const [f, g] of [[fa, fb], [fb, fa]] as const) if (f.surf.kind === 'nurbs' || g.surf.kind === 'nurbs') for (const ring of regionRings(f.region)) for (const seg of ring) {
      const rawK = curve3Of(f, seg, tol);
      if (fastEndpointSurelyOff(g, pointOf(rawK, 0), 3 * tol) || fastEndpointSurelyOff(g, pointOf(rawK, 1), 3 * tol)) continue;
      const k = exactly(rawK, tol);
      if (AT_FIFTHS.every(u => offSurface(g, pointOf(k, u), tol) <= tol)) {
        const targetAlong = g === fa ? alongA : alongB;
        const p0 = startOf(k), p1 = endOf(k);
        const dup = targetAlong.some(existing => {
          const e0 = startOf(existing), e1 = endOf(existing);
          const fwd = dist(p0, e0) <= tol && dist(p1, e1) <= tol;
          const rev = dist(p0, e1) <= tol && dist(p1, e0) <= tol;
          if (!fwd && !rev) return false;
          if (fwd && INNER_QUARTERS.every(u => dist(pointOf(k, u), pointOf(existing, u)) <= tol)) return true;
          if (rev && INNER_QUARTERS.every(u => dist(pointOf(k, u), pointOf(existing, 1 - u)) <= tol)) return true;
          return false;
        });
        if (dup) continue;
        if (INNER_QUARTERS.every(u => locateInRegion(to2(g, pointOf(k, u)), g.region, curveSnapTol) === 'boundary')) continue;
        g.cuts.push(curve2(g, k, tol)); targetAlong.push(k); along.push(k);
      }
    }
    const alongWithin = (x: P3, r: number) => along.some(k => onCurve(k, x, r) !== null || dist(x, startOf(k)) <= r || dist(x, endOf(k)) <= r);
    const onAlong = (x: P3) => alongWithin(x, curveSnapTol);
    const patchOf = (f: GFace): Patch => {
      let p = marchPatches.get(f);
      if (!p) {
        const s = f.surf;
        let d1: ((q: XY, out: Float64Array | number[]) => boolean) | undefined;
        if (s.kind === 'plane') {
          const ox = s.o[0], oy = s.o[1], oz = s.o[2];
          const e1x = s.e1[0], e1y = s.e1[1], e1z = s.e1[2];
          const e2x = s.e2[0], e2y = s.e2[1], e2z = s.e2[2];
          d1 = (q, out) => {
            const u = q[0], v = q[1];
            out[0] = ox + e1x * u + e2x * v; out[1] = oy + e1y * u + e2y * v; out[2] = oz + e1z * u + e2z * v;
            out[3] = e1x; out[4] = e1y; out[5] = e1z;
            out[6] = e2x; out[7] = e2y; out[8] = e2z;
            return true;
          };
        } else if (s.kind === 'cylinder') {
          const cx = s.c[0], cy = s.c[1], cz = s.c[2];
          const ax = s.a[0], ay = s.a[1], az = s.a[2];
          const e1x = s.e1[0], e1y = s.e1[1], e1z = s.e1[2];
          const e2x = s.e2[0], e2y = s.e2[1], e2z = s.e2[2];
          const r = s.r, sgn = s.s, invSR = 1 / (sgn * r);
          d1 = (q, out) => {
            const th = q[0] * invSR, v = q[1], c = Math.cos(th), sn = Math.sin(th), rc = r * c, rs = r * sn;
            out[0] = cx + ax * v + e1x * rc + e2x * rs;
            out[1] = cy + ay * v + e1y * rc + e2y * rs;
            out[2] = cz + az * v + e1z * rc + e2z * rs;
            out[3] = (-e1x * sn + e2x * c) * sgn;
            out[4] = (-e1y * sn + e2y * c) * sgn;
            out[5] = (-e1z * sn + e2z * c) * sgn;
            out[6] = ax; out[7] = ay; out[8] = az;
            return true;
          };
        } else if (s.d1Into) {
          const d1Into = s.d1Into, invKu = 1 / s.ku, invKv = 1 / s.kv;
          const u0 = s.U[0], u1 = s.U[1], v0 = s.V[0], v1 = s.V[1];
          d1 = (q, out) => {
            const u = q[0] * invKu, v = q[1] * invKv;
            if (!Number.isFinite(u) || !Number.isFinite(v)) return false;
            const cu = u < u0 ? u0 : u > u1 ? u1 : u;
            const cv = v < v0 ? v0 : v > v1 ? v1 : v;
            if (!d1Into(cu, cv, out)) return false;
            if (cu !== u || cv !== v) {
              const du = u - cu, dv = v - cv;
              out[0] += du * out[3] + dv * out[6];
              out[1] += du * out[4] + dv * out[7];
              out[2] += du * out[5] + dv * out[8];
            }
            out[3] *= invKu; out[4] *= invKu; out[5] *= invKu;
            out[6] *= invKv; out[7] *= invKv; out[8] *= invKv;
            return true;
          };
        }
        p = (d1 ? { at: (q: XY) => to3Extended(f, q), d1, box: box(f) } : { at: (q: XY) => to3Extended(f, q), box: box(f) }) as Patch;
        marchPatches.set(f, p);
      }
      return p;
    };
    const PA = patchOf(fa), PB = patchOf(fb);
    let chains;
    // Ends of curves already found on either face (from their other neighbours) that lie on both surfaces.
    const given = [fa, fb].flatMap(f => f.cuts.flatMap(g => [0, 1].map(u => to3(f, segAtAny(g, u))))).filter(x => offSurface(fa, x, marchTol) <= marchTol && offSurface(fb, x, marchTol) <= marchTol);
    const reach = Math.max(diag / 80, marchStepMinTol);
    const runIntersect = (seeds: readonly P3[]) => intersectPatches(PA, PB, { step: reach, tolerance: marchTol, ...(along.length ? { skip: onAlong, skipNear: alongWithin } : {}), ...(seeds.length ? { seeds } : {}) });
    try { chains = runIntersect(given); }
    catch (e) {
      if (!(e instanceof SurfaceIntersectionError)) throw e;
      const detail = e.message.replace(/^Surface intersection: /, '');
      if (detail === 'boundary bracket has no inside starting point' && A.kind === 'nurbs' && B.kind === 'nurbs' && A.rev && B.rev) {
        const isolated = A.rev.profile.kind === 'arc'
          ? isolatedSphereConeSeams(A, B, A.rev, B.rev, tol)
          : isolatedSphereConeSeams(B, A, B.rev, A.rev, tol);
        if (isolated) { fa.isolatedSeam = true; return; }
      }
      throw new Refused(`the surfaces of ${fa.name ?? 'a face'} and ${fb.name ?? 'a face'} meet along a curve that cannot be traced (${detail})`);
    }
    // Boundary-curve grazing fallback (#5054): when the coarse grid finds no chains (`chains.length === 0`),
    // a short grazing arc (< reach, e.g. a fillet torus grazing a hole lip by sub-micrometre depth) may have been
    // stepped over. Refine local minima of `offSurface` along boundary segments and retry with any grazing seeds.
    if (!chains.length) {
      const grazeSeeds: P3[] = [...given];
      const grazeSearchTol = marchTol * 20;
      const nGrazeSamples = 16;
      const grazePhi = 0.6180339887498949;
      const ds = new Float64Array(nGrazeSamples + 1);
      for (const [f, g] of [[fa, fb], [fb, fa]] as const) {
        for (const ring of regionRings(f.region)) {
          for (const seg of ring) {
            const rawK = curve3Of(f, seg, tol);
            let hasNear = false;
            for (let si = 0; si <= nGrazeSamples; si++) {
              const pt = pointOf(rawK, si / nGrazeSamples);
              if (pt[0] < g.min[0] - grazeSearchTol || pt[0] > g.max[0] + grazeSearchTol
                || pt[1] < g.min[1] - grazeSearchTol || pt[1] > g.max[1] + grazeSearchTol
                || pt[2] < g.min[2] - grazeSearchTol || pt[2] > g.max[2] + grazeSearchTol) {
                ds[si] = Infinity;
                continue;
              }
              const d = offSurface(g, pt, grazeSearchTol);
              ds[si] = d;
              if (d <= grazeSearchTol) hasNear = true;
            }
            if (!hasNear) continue;
            for (let si = 0; si <= nGrazeSamples; si++) {
              const d = ds[si];
              if (d > grazeSearchTol) continue;
              if (si > 0 && d > ds[si - 1]) continue;
              if (si < nGrazeSamples && d > ds[si + 1]) continue;
              let lo = Math.max(0, (si - 1) / nGrazeSamples), hi = Math.min(1, (si + 1) / nGrazeSamples);
              let x1 = hi - grazePhi * (hi - lo), x2 = lo + grazePhi * (hi - lo);
              let f1 = offSurface(g, pointOf(rawK, x1), grazeSearchTol);
              let f2 = offSurface(g, pointOf(rawK, x2), grazeSearchTol);
              for (let it = 0; it < 24; it++) {
                if (f1 < f2) {
                  hi = x2; x2 = x1; f2 = f1;
                  x1 = hi - grazePhi * (hi - lo);
                  f1 = offSurface(g, pointOf(rawK, x1), grazeSearchTol);
                } else {
                  lo = x1; x1 = x2; f1 = f2;
                  x2 = lo + grazePhi * (hi - lo);
                  f2 = offSurface(g, pointOf(rawK, x2), grazeSearchTol);
                }
              }
              const ptMin = pointOf(rawK, 0.5 * (lo + hi));
              if (offSurface(fa, ptMin, marchTol) <= marchTol && offSurface(fb, ptMin, marchTol) <= marchTol) {
                if (along.length && alongWithin(ptMin, curveSnapTol)) continue;
                if (!grazeSeeds.some(q => dist(q, ptMin) <= marchTol)) grazeSeeds.push(ptMin);
              }
            }
          }
        }
      }
      if (grazeSeeds.length > given.length) {
        try { chains = runIntersect(grazeSeeds); } catch { /* leave chains empty if grazing seed is isolated touch */ }
      }
    }
    // Exact Jordan-curve early rejection for marched chains lying strictly inside a trimmed-out hole or outside a face:
    // if the padded 2D parameter AABB of a chain lies strictly outside `f.region` (crosses zero boundary curves and
    // center is `'out'`), the connected chain cannot enter `f.region` anywhere — skip toPoles / chainCurve / paramCuts (#5923).
    const chainStrictlyOutsideRegion = (pts2: readonly XY[], f: GFace): boolean => {
      if (!pts2.length) return true;
      if (locateInRegion(pts2[0], f.region, curveSnapTol) !== 'out') return false;
      let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
      for (let i = 0; i < pts2.length; i++) {
        const pu = pts2[i][0], pv = pts2[i][1];
        if (!Number.isFinite(pu) || !Number.isFinite(pv)) return false;
        if (pu < u0) u0 = pu; if (pu > u1) u1 = pu;
        if (pv < v0) v0 = pv; if (pv > v1) v1 = pv;
      }
      if (f.surf.kind === 'cylinder' && u1 - u0 > Math.PI * f.surf.r * 0.5) return false;
      const pad = Math.max(reach, 4 * tol);
      return uvBoxStrictlyOutsideRegion(u0 - pad, u1 + pad, v0 - pad, v1 + pad, f, curveSnapTol);
    };
    for (const chain of chains) {
      // A chain running along such an edge is that edge again. The marcher itself only converges to
      // `marchTol`, so check the full chain against `Math.max(curveSnapTol, marchTol)` rather than
      // `curveSnapTol` alone — otherwise a single point drifting ~2e-5 mm (< marchTol) emits a
      // duplicate marched curve on top of the exact boundary edges (`along`) (#4206).
      const alongDupTol = Math.max(curveSnapTol, marchTol);
      if (along.length && chain.points.every(p => alongWithin(p, alongDupTol))) continue;
      if (chainStrictlyOutsideRegion(chain.uvA, fa) || chainStrictlyOutsideRegion(chain.uvB, fb)) continue;
      if (touched && chain.touches) appendAll(touched, chain.touches);
      const extended = along.length
        ? toAlongBoundary(toPoles(chain, fa, fb, PA.box, PB.box, reach, tols), along, fa, fb, PA.box, PB.box, reach, tols)
        : toPoles(chain, fa, fb, PA.box, PB.box, reach, tols);
      paramCuts(chainCurve(extended, { A: PA, B: PB }), 0, 1, true);
    }
  };
  // Surfaces of revolution (cones, spheres, tori) meeting a plane square to their axis or through it,
  // a sphere meeting any plane, and coaxial ones meeting each other: exact circles, lines and arcs.
  if ((A.kind === 'nurbs' && B.kind !== 'nurbs' && patchClearOf(A, B, broadPhasePadTol)) || (B.kind === 'nurbs' && A.kind !== 'nurbs' && patchClearOf(B, A, broadPhasePadTol)) || (A.kind === 'nurbs' && B.kind === 'nurbs' && nurbsHullsSeparated(A, B, broadPhasePadTol))) return;
  if ((A.kind === 'nurbs' || B.kind === 'nurbs') && tryRevolutionPairCuts(fa, fb, A, B, tol, span, curveSnapTol, touched, surfaceTouches, addCut, pairState)) return;
  if (A.kind === 'nurbs' || B.kind === 'nurbs') { march(); return; }
  if (A.kind === 'plane' && B.kind === 'plane') {
    const D = cross(A.n, B.n);
    if (len(D) < 1e-12) { if (Math.abs(dot(A.n, sub(B.o, A.o))) <= tol) { same(fb, fa); same(fa, fb); } return; }
    const det = lenSq(D), da = dot(A.n, A.o), db = dot(B.n, B.o);
    lineCuts(scale(addScaled(scale(cross(B.n, D), da), cross(D, A.n), db), 1 / det), unit(D));
    return;
  }
  if (A.kind === 'cylinder' && B.kind === 'cylinder') {
    if (len(cross(A.a, B.a)) > 1e-9) {
      // Crossing axes: apart, or a quartic. On the smaller cylinder S at angle θ, the points along its
      // axis on the larger cylinder L solve a quadratic in the axial coordinate; when it has two roots
      // for every θ, the curve is two closed branches.
      const w = cross(A.a, B.a), gap = Math.abs(dotSub(B.c, A.c, unit(w)));
      if (gap >= A.r + B.r - tol) return;
      const mitreTol = Math.min(
        tol * 1e-2,
        Math.max(2e-9 * Math.max(1, A.r, B.r), (tol * tol) / Math.max(1e-6, 2 * Math.max(A.r, B.r))),
      );
      if (Math.abs(A.r - B.r) <= mitreTol && gap <= mitreTol) {
        // Equal radii, axes meeting at O (two fillets meeting in a mitre): the points equally far from both
        // axes lie on the planes through O normal to a₁ − a₂ and a₁ + a₂ — two ellipses, on either cylinder.
        const d = sub(B.c, A.c), k = dot(A.a, B.a), sa = (dot(d, A.a) - k * dot(d, B.a)) / (1 - k * k), O = addScaled(A.c, A.a, sa);
        const ac0 = A.c[0], ac1 = A.c[1], ac2 = A.c[2];
        const ae1x = A.e1[0], ae1y = A.e1[1], ae1z = A.e1[2];
        const ae2x = A.e2[0], ae2y = A.e2[1], ae2z = A.e2[2];
        const aax = A.a[0], aay = A.a[1], aaz = A.a[2], ar = A.r;
        for (const n of [dir3(A.a, B.a), unit(add(A.a, B.a))]) {
          const nx = n[0], ny = n[1], nz = n[2];
          const invAlong = 1 / (nx * aax + ny * aay + nz * aaz);
          const nDotC = (nx * O[0] + ny * O[1] + nz * O[2]) - (nx * ac0 + ny * ac1 + nz * ac2);
          const nDotE1 = (nx * ae1x + ny * ae1y + nz * ae1z) * ar;
          const nDotE2 = (nx * ae2x + ny * ae2y + nz * ae2z) * ar;
          const ellipseAt = ((th: number): P3 => {
            const ct = Math.cos(th), st = Math.sin(th);
            const h = (nDotC - nDotE1 * ct - nDotE2 * st) * invAlong;
            const rc = ar * ct, rs = ar * st;
            return [ac0 + ae1x * rc + ae2x * rs + aax * h, ac1 + ae1y * rc + ae2y * rs + aay * h, ac2 + ae1z * rc + ae2z * rs + aaz * h];
          }) as ((th: number) => P3) & { into?: (th: number, out: Float64Array) => void };
          ellipseAt.into = (th, out) => {
            const ct = Math.cos(th), st = Math.sin(th);
            const h = (nDotC - nDotE1 * ct - nDotE2 * st) * invAlong;
            const rc = ar * ct, rs = ar * st;
            out[0] = ac0 + ae1x * rc + ae2x * rs + aax * h;
            out[1] = ac1 + ae1y * rc + ae2y * rs + aay * h;
            out[2] = ac2 + ae1z * rc + ae2z * rs + aaz * h;
          };
          paramCuts(ellipseAt, A.ref - Math.PI, A.ref + Math.PI);
        }
        return;
      }
      const [S, L] = A.r <= B.r ? [A, B] : [B, A], dPerp = subScaled(S.a, L.a, dot(S.a, L.a)), qa = lenSq(dPerp);
      const coeff = (th: number) => { const q = add(sub(S.c, L.c), addScaled(scale(S.e1, S.r * Math.cos(th)), S.e2, S.r * Math.sin(th))), wp = subScaled(q, L.a, dot(q, L.a)); return { q, b: dot(wp, dPerp), c: lenSq(wp) - L.r * L.r }; };
      const disc = (th: number) => { const { b, c } = coeff(th); return b * b - qa * c; }, N = 720, margin = 1e-6 * L.r * L.r * qa;
      const ds = Array.from({ length: N }, (_, i) => disc(S.ref - Math.PI + TWO_PI * i / N));
      if (maxOf(ds) < -margin) return;
      const point = (th: number, sign: number): P3 => { const { q, b, c } = coeff(th), t = (-b + sign * Math.sqrt(Math.max(0, b * b - qa * c))) / qa; return addScaled(add(L.c, q), S.a, t); };
      if (minOf(ds) > margin) {
        // The smaller cylinder passes right through: two closed branches over the whole turn.
        for (const sign of [-1, 1]) paramCuts(th => point(th, sign), S.ref - Math.PI, S.ref + Math.PI);
        return;
      }
      const emitPartialBranches = (rawZeros: number[]): void => {
        const sorted = [...rawZeros].sort((a, b) => a - b);
        const firstUp = disc(sorted[0] + Math.min(1e-6, (sorted[1] - sorted[0]) * 0.25)) > 0;
        const ordered = firstUp ? sorted : [...sorted.slice(1), sorted[0] + TWO_PI];
        for (let k = 0; k < ordered.length; k += 2) {
          const ta = ordered[k], tb = ordered[k + 1], mid = (ta + tb) / 2, half = (tb - ta) / 2;
          const at = (psi: number) => point(mid - half * Math.cos(psi), Math.sin(psi) >= 0 ? 1 : -1);
          // Keep each return branch open for trim lookup at the loop's coincident start and end.
          paramCuts(at, 0, Math.PI);
          paramCuts(at, Math.PI, TWO_PI);
        }
      };
      if (!ds.some(v => v < -margin)) {
        // The quadratic's discriminant either stays strictly positive, only touches zero (tangent
        // double zero), or dips strictly below zero in a narrow band narrower than -margin (#4296).
        const at = (i: number) => S.ref - Math.PI + TWO_PI * i / N, doubles: number[] = [];
        const narrowZeros: number[] = [];
        let hasAmbiguousDip = false;
        const doubleZeroTol = 1e-13 * L.r * L.r * qa + 1e-300;
        for (let i = 0; i < N; i++) {
          if (!(ds[i] <= ds[(i - 1 + N) % N] && ds[i] <= ds[(i + 1) % N] && ds[i] <= margin)) continue;
          const leftBound = at(i - 1), rightBound = at(i + 1);
          let lo = leftBound, hi = rightBound;
          for (let it = 0; it < 100; it++) { const m1 = hi - (hi - lo) * 0.6180339887, m2 = lo + (hi - lo) * 0.6180339887; if (disc(m1) < disc(m2)) hi = m2; else lo = m1; }
          const th = (lo + hi) / 2;
          const dMin = disc(th);
          if (dMin > doubleZeroTol) continue;
          if (dMin < -doubleZeroTol) {
            // Narrow strictly negative trough (e.g. equal-radius crossing cylinders with tiny axis offset, #4296):
            // bracket outward to the nearest strictly positive samples and bisect both zero crossings.
            let li = i - 1;
            while (li > i - N && !(disc(at(li)) > 0)) li--;
            let ri = i + 1;
            while (ri < i + N && !(disc(at(ri)) > 0)) ri++;
            if (!(disc(at(li)) > 0 && disc(at(ri)) > 0)) { hasAmbiguousDip = true; break; }
            let l1 = at(li), h1 = th;
            for (let it = 0; it < 80; it++) { const m = (l1 + h1) / 2; if (disc(m) > 0) l1 = m; else h1 = m; }
            let l2 = th, h2 = at(ri);
            for (let it = 0; it < 80; it++) { const m = (l2 + h2) / 2; if (disc(m) > 0) h2 = m; else l2 = m; }
            const z1 = (l1 + h1) / 2, z2 = (l2 + h2) / 2;
            if (!narrowZeros.some(z => Math.abs(z - z1) < 1e-11)) narrowZeros.push(z1);
            if (!narrowZeros.some(z => Math.abs(z - z2) < 1e-11)) narrowZeros.push(z2);
            continue;
          }
          if (!doubles.some(z => Math.abs(z - th) < 1e-6)) doubles.push(th);
        }
        if (hasAmbiguousDip) { march(); return; }
        if (narrowZeros.length >= 2 && narrowZeros.length % 2 === 0 && doubles.length === 0) {
          emitPartialBranches(narrowZeros);
          return;
        }
        if (narrowZeros.length === 0 && doubles.length === 0) {
          for (const sign of [-1, 1]) paramCuts(th => point(th, sign), S.ref - Math.PI, S.ref + Math.PI);
          return;
        }
        if (narrowZeros.length > 0) { march(); return; }
        // Unequal radii (equal ones meeting in a mitre are taken above): the smaller cylinder touches the
        // larger one's wall from inside at each double zero, the curve's two loops meeting there where the
        // walls are tangent. Each root t±(θ) is continuous but turns a corner at the touch, so each is cut
        // into pieces between consecutive double zeros: every piece then ends exactly at a touch point, and
        // the faces' arrangements and the stitch meet the four pieces there, not a curve passing through.
        if (Math.abs(A.r - B.r) > tol) {
          let inside = false;
          for (const th of doubles) {
            const x = point(th, 1), wa = locateInRegion(to2(fa, x), fa.region, curveSnapTol), wb = locateInRegion(to2(fb, x), fb.region, curveSnapTol);
            if (wa !== 'out' && wb !== 'out') inside = true;
          }
          if (inside) {
            doubles.sort((a, b) => a - b);
            if (touched) for (const th of doubles) touched.push(point(th, 1));
            for (const sign of [-1, 1]) for (let k = 0; k < doubles.length; k++)
              paramCuts(branchOf(point, sign), doubles[k], k + 1 < doubles.length ? doubles[k + 1] : doubles[0] + TWO_PI);
            return;
          }
        }
        if (!doubles.length || doubles.length % 2) { march(); return; }
        doubles.sort((a, b) => a - b);
        const sigma = (th: number) => { let k = 0; const t = ((th - (S.ref - Math.PI)) % TWO_PI + TWO_PI) % TWO_PI + S.ref - Math.PI; for (const z of doubles) if (z < t) k++; return k % 2 ? -1 : 1; };
        for (const sign of [-1, 1]) paramCuts(th => {
          const { q, b, c } = coeff(th), t = (-b + sign * sigma(th) * Math.sqrt(Math.max(0, b * b - qa * c))) / qa;
          return addScaled(add(L.c, q), S.a, t);
        }, S.ref - Math.PI, S.ref + Math.PI);
        return;
      }
      // It passes partly through: one closed loop per angular interval where the quadratic has roots. With
      // θ = θm − Δ·cos ψ the square root at the interval's ends becomes smooth (1 − cos ψ ≈ ψ²/2), and
      // the branch is the sign of sin ψ.
      const zeros: number[] = [];
      const zeroTol = 1e-12 * L.r * L.r * qa;
      for (let i = 0; i < N; i++) {
        const a0 = ds[i], a1 = ds[(i + 1) % N]; if ((a0 > 0) === (a1 > 0)) continue;
        if (Math.min(Math.abs(a0), Math.abs(a1)) < zeroTol && Math.abs(a0 - a1) < 2 * zeroTol) { march(); return; }
        let lo = S.ref - Math.PI + TWO_PI * i / N, hi = lo + TWO_PI / N; const up = a0 < a1;
        for (let it = 0; it < 80; it++) { const m = (lo + hi) / 2; if ((disc(m) > 0) === up) hi = m; else lo = m; }
        zeros.push((lo + hi) / 2);
      }
      if (zeros.length < 2 || zeros.length % 2) { march(); return; }
      emitPartialBranches(zeros);
      return;
    }
    const d = sub(B.c, A.c), dPerp = subScaled(d, A.a, dot(d, A.a)), D = len(dPerp);
    if (D <= tol && Math.abs(A.r - B.r) <= tol) { same(fb, fa); same(fa, fb); return; }
    if (D <= tol || D > A.r + B.r + tol || D < Math.abs(A.r - B.r) - tol) return;
    const x = (D * D + A.r * A.r - B.r * B.r) / (2 * D), h = Math.sqrt(Math.max(0, A.r * A.r - x * x)), ux = div3(dPerp, D), uy = cross(A.a, ux);
    const internalTangent = D <= Math.abs(A.r - B.r) + tol;
    const tangent = h <= tol || D >= A.r + B.r - tol || internalTangent;
    if (internalTangent && surfaceTouches) {
      const sgn = A.r >= B.r ? 1 : -1;
      const p0 = addScaled(A.c, ux, sgn * A.r);
      const ia = intervals(fa, { kind: 'line', p: p0, d: A.a, lo: -span, hi: span }, tol);
      if (ia.length) {
        const ov = overlaps(ia, intervals(fb, { kind: 'line', p: p0, d: A.a, lo: -span, hi: span }, tol));
        for (let oi = 0; oi < ov.length; oi++) {
          const lo = ov[oi][0], hi = ov[oi][1];
          if ((hi - lo) * len(A.a) > tol) {
            surfaceTouches.push({ x: addScaled(p0, A.a, 0.5 * (lo + hi)), n: scale(ux, sgn) });
          }
        }
      }
    }
    for (const sgn of tangent ? [0] : [-1, 1]) lineCuts(add(A.c, addScaled(scale(ux, x), uy, sgn * h)), A.a);
    return;
  }
  const [P, C] = (A.kind === 'plane' ? [A, B] : [B, A]) as [Plane, Cylinder];
  const along = dot(P.n, C.a), extent = Math.max(dist(fa.max, fa.min), dist(fb.max, fb.min), C.r);
  // Parallel to the axis to within the tolerance over the faces (a plane turned by rounding meets the
  // cylinder in its rulings, not in an ellipse taller than the model).
  if (Math.abs(along) * extent <= tol) {
    const n = unit(subScaled(P.n, C.a, along)), delta = dot(n, sub(C.c, P.o));
    if (Math.abs(delta) > C.r + tol) return;
    const foot = subScaled(C.c, n, delta), w = unitCross(C.a, n), h = Math.sqrt(Math.max(0, C.r * C.r - delta * delta));
    if (h <= tol) return;
    for (const sgn of [-1, 1]) lineCuts(addScaled(foot, w, sgn * h), C.a);
    return;
  }
  // Square to the axis to within the tolerance across the cylinder: a cross-section circle.
  if (Math.sqrt(Math.max(0, 1 - along * along)) * C.r <= tol) {
    const h0 = (dot(P.n, P.o) - dot(P.n, C.c)) / along, centre = addScaled(C.c, C.a, h0);
    circleCuts(centre, C.a, C.e1, C.r, C.ref - Math.PI);
    return;
  }
  // A plane at an angle: the ellipse V(θ) = (d − n·(c + r ρ(θ))) / (n·a) over one turn.
  const dP = dot(P.n, P.o);
  paramCuts(th => { const rho = addScaled(scale(C.e1, Math.cos(th)), C.e2, Math.sin(th)), base = addScaled(C.c, rho, C.r); return addScaled(base, C.a, (dP - dot(P.n, base)) / along); }, C.ref - Math.PI, C.ref + Math.PI);
}

/**
 * A marched cut between t0 and t1 with its ends moved onto the exact points where they cross a boundary edge of either
 * face (that edge meeting the other face's surface). The march traces the curve to its own tolerance (100 × tol), so
 * the cuts of two faces sharing an edge — a lofted tool's patches — ended up to that far apart along it, and a loop of
 * cuts across them did not close (R10.B, D99). Within 300 × tol of such a crossing; the rest of the curve is carried
 * along linearly in t.
 */
function snapEndsWithMoves(fa: GFace, fb: GFace, at: (t: number) => P3, t0: number, t1: number, tols: BooleanTolerances): { readonly k: Extract<Curve3, { kind: 'param' }>; readonly m0: P3; readonly m1: P3 } {
  const reach = tols.marchEndSnapTol, tol = tols.baseTol, moves: P3[] = [];
  for (const t of [t0, t1]) {
    const x = at(t); let best: P3 | null = null, bd = reach;
    for (const [f, g] of [[fa, fb], [fb, fa]] as const) for (const ring of regionRings(f.region)) for (const seg of ring) {
      const c = edgeCrossing(curve3Of(f, seg, tol), g, x, reach, tol), d = c ? dist(c, x) : Infinity;
      if (c && d <= bd) { best = c; bd = d; }
    }
    moves.push(best ? sub(best, x) : ZERO3);
  }
  const [m0, m1] = moves;
  if (m0[0] === 0 && m0[1] === 0 && m0[2] === 0 && m1[0] === 0 && m1[1] === 0 && m1[2] === 0) {
    return { k: { kind: 'param', at, t0, t1 }, m0: ZERO3, m1: ZERO3 };
  }
  const w = t1 - t0, invW = 1 / w;
  const m0x = m0[0], m0y = m0[1], m0z = m0[2], m1x = m1[0], m1y = m1[1], m1z = m1[2];
  const atWithInto = at as ((t: number) => P3) & { readonly into?: (t: number, out: Float64Array | number[]) => void };
  const shifted = ((t: number): P3 => {
    const p = at(t), a = (t1 - t) * invW, b = (t - t0) * invW;
    return [p[0] + m0x * a + m1x * b, p[1] + m0y * a + m1y * b, p[2] + m0z * a + m1z * b];
  }) as ((t: number) => P3) & { into?: (t: number, out: Float64Array | number[]) => void };
  if (atWithInto.into) {
    const baseInto = atWithInto.into;
    shifted.into = (t, out) => {
      baseInto(t, out);
      const a = (t1 - t) * invW, b = (t - t0) * invW;
      out[0] += m0x * a + m1x * b; out[1] += m0y * a + m1y * b; out[2] += m0z * a + m1z * b;
    };
  }
  return { k: { kind: 'param', at: shifted, t0, t1 }, m0, m1 };
}

/**
 * Convert a marched piecewise cubic Hermite `chainCurve` sub-range `[t0, t1]` (with optional exact linear
 * `snapEnds` shift `(m0, m1)`) into a single shared compact G¹ cubic B-spline `Curve` (`src`), certified
 * against every dropped Hermite station and midpoint to `<= min(0.2 * edgeFitTol, 2e-8)`.
 * Eliminates 16×–32× `fitPieces` edge fragmentation, prevents `fa`/`fb` asymmetric bisection mismatches,
 * and unlocks exact 3-point Gauss–Legendre Green's area integration on planar faces (#6004, #6039).
 */
function packMarchedChainCut(
  snapped: Extract<Curve3, { kind: 'param' }>,
  rawChainAt: (t: number) => P3,
  t0: number,
  t1: number,
  m0: P3,
  m1: P3,
  tols: BooleanTolerances,
): Curve3 {
  if (!(t1 > t0)) return snapped;
  const data = chainCurveHermiteData(rawChainAt);
  if (!data || data.pts.length < 2 || !(data.L > 0)) return snapped;
  const { pts, tans, s, L } = data;
  const sStart = clamp(t0, 0, 1) * L, sEnd = clamp(t1, 0, 1) * L, sSpan = sEnd - sStart;
  if (!(sSpan > 1e-12)) return snapped;
  const evalD1 = (sv: number): { p: P3; v: P3 } => {
    let i = 0, hi = pts.length - 2;
    while (i < hi) { const m = (i + hi + 1) >> 1; if (s[m] <= sv) i = m; else hi = m - 1; }
    const d = s[i + 1] - s[i] || 1, u = (sv - s[i]) / d, u2 = u * u, u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1, h10 = (u3 - 2 * u2 + u) * d, h01 = -2 * u3 + 3 * u2, h11 = (u3 - u2) * d;
    const g00 = (6 * u2 - 6 * u) / d, g10 = 3 * u2 - 4 * u + 1, g01 = (-6 * u2 + 6 * u) / d, g11 = 3 * u2 - 2 * u;
    const p0 = pts[i], p1 = pts[i + 1], v0 = tans[i], v1 = tans[i + 1];
    return {
      p: [p0[0] * h00 + v0[0] * h10 + p1[0] * h01 + v1[0] * h11, p0[1] * h00 + v0[1] * h10 + p1[1] * h01 + v1[1] * h11, p0[2] * h00 + v0[2] * h10 + p1[2] * h01 + v1[2] * h11],
      v: [p0[0] * g00 + v0[0] * g10 + p1[0] * g01 + v1[0] * g11, p0[1] * g00 + v0[1] * g10 + p1[1] * g01 + v1[1] * g11, p0[2] * g00 + v0[2] * g10 + p1[2] * g01 + v1[2] * g11],
    };
  };
  const P: P3[] = [], V: P3[] = [], S: number[] = [];
  const st0 = evalD1(sStart);
  P.push(st0.p); V.push(st0.v); S.push(sStart);
  const epsS = 1e-9 * sSpan;
  for (let i = 0; i < s.length; i++) {
    if (s[i] > sStart + epsS && s[i] < sEnd - epsS) {
      P.push([pts[i][0], pts[i][1], pts[i][2]]);
      V.push([tans[i][0], tans[i][1], tans[i][2]]);
      S.push(s[i]);
    }
  }
  const st1 = evalD1(sEnd);
  P.push(st1.p); V.push(st1.v); S.push(sEnd);
  const hasShift = m0[0] !== 0 || m0[1] !== 0 || m0[2] !== 0 || m1[0] !== 0 || m1[1] !== 0 || m1[2] !== 0;
  if (hasShift) {
    const invSpan = 1 / sSpan;
    const dmx = (m1[0] - m0[0]) * invSpan, dmy = (m1[1] - m0[1]) * invSpan, dmz = (m1[2] - m0[2]) * invSpan;
    for (let k = 0; k < P.length; k++) {
      const f = (S[k] - sStart) * invSpan, omf = 1 - f;
      P[k][0] += m0[0] * omf + m1[0] * f; P[k][1] += m0[1] * omf + m1[1] * f; P[k][2] += m0[2] * omf + m1[2] * f;
      V[k][0] += dmx; V[k][1] += dmy; V[k][2] += dmz;
    }
  }
  const M = P.length - 1;
  if (M < 1) return snapped;
  const tolC = Math.min(tols.edgeFitTol * 0.1, 2e-8);
  const tolC2 = tolC * tolC;
  // Precompute sub-span Hermite midpoints for exact midpoint certification during coalescing.
  const midX = new Float64Array(M), midY = new Float64Array(M), midZ = new Float64Array(M);
  for (let k = 0; k < M; k++) {
    const dk = S[k + 1] - S[k], p0 = P[k], p1 = P[k + 1], v0 = V[k], v1 = V[k + 1];
    midX[k] = 0.5 * (p0[0] + p1[0]) + 0.125 * dk * (v0[0] - v1[0]);
    midY[k] = 0.5 * (p0[1] + p1[1]) + 0.125 * dk * (v0[1] - v1[1]);
    midZ[k] = 0.5 * (p0[2] + p1[2]) + 0.125 * dk * (v0[2] - v1[2]);
  }
  const testMerge = (i0: number, i1: number): { q1: P3; q2: P3; err2: number } | null => {
    const D = S[i1] - S[i0];
    if (!(D > 0)) return null;
    const p0 = P[i0], p1 = P[i1], v0 = V[i0], v1 = V[i1];
    if (i1 === i0 + 1) {
      const h = D / 3;
      return {
        q1: [p0[0] + v0[0] * h, p0[1] + v0[1] * h, p0[2] + v0[2] * h],
        q2: [p1[0] - v1[0] * h, p1[1] - v1[1] * h, p1[2] - v1[2] * h],
        err2: 0,
      };
    }
    const v0x = v0[0], v0y = v0[1], v0z = v0[2], v1x = v1[0], v1y = v1[1], v1z = v1[2];
    const v0l = Math.hypot(v0x, v0y, v0z), v1l = Math.hypot(v1x, v1y, v1z);
    if (!(v0l > 1e-12 && v1l > 1e-12)) return null;
    const t0x = v0x / v0l, t0y = v0y / v0l, t0z = v0z / v0l;
    const t1x = v1x / v1l, t1y = v1y / v1l, t1z = v1z / v1l;
    if (t0x * t1x + t0y * t1y + t0z * t1z <= 0.15) return null;
    const invD = 1 / D;
    const p0x = p0[0], p0y = p0[1], p0z = p0[2], p1x = p1[0], p1y = p1[1], p1z = p1[2];
    const cdx = p1x - p0x, cdy = p1y - p0y, cdz = p1z - p0z;
    const chord = Math.hypot(cdx, cdy, cdz);
    if (!(chord > 1e-12)) return null;
    // Exact O(alpha^6) G1 circular-arc handle seed: (chord/3) * 2 / (1 + cos(theta_i)) = (4/3) R tan(alpha/4).
    const c0 = (cdx * t0x + cdy * t0y + cdz * t0z) / chord;
    const c1 = (cdx * t1x + cdy * t1y + cdz * t1z) / chord;
    if (!(c0 > 0.25 && c1 > 0.25)) return null;
    let h0 = (chord / 3) * (2 / (1 + c0));
    let h1 = (chord / 3) * (2 / (1 + c1));
    // Refine (h0, h1) with 1 normal-projected 2x2 least-squares pass so asymmetric/spline curves also achieve O(h^6)
    // geometric accuracy without tangential parameterization bias.
    let m00 = 0, m01 = 0, m11 = 0, b0 = 0, b1 = 0;
    const addNormalSample = (u: number, sx: number, sy: number, sz: number, tx: number, ty: number, tz: number) => {
      const om = 1 - u, u2 = u * u, om2 = om * om;
      const w0 = om2 * (1 + 2 * u), w1 = u2 * (3 - 2 * u);
      const c0b = 3 * om2 * u, c1b = -3 * om * u2;
      const rx = sx - (w0 * p0x + w1 * p1x), ry = sy - (w0 * p0y + w1 * p1y), rz = sz - (w0 * p0z + w1 * p1z);
      const rDot = rx * tx + ry * ty + rz * tz;
      const rpx = rx - rDot * tx, rpy = ry - rDot * ty, rpz = rz - rDot * tz;
      const f0Dot = t0x * tx + t0y * ty + t0z * tz;
      const f0x = c0b * (t0x - f0Dot * tx), f0y = c0b * (t0y - f0Dot * ty), f0z = c0b * (t0z - f0Dot * tz);
      const f1Dot = t1x * tx + t1y * ty + t1z * tz;
      const f1x = c1b * (t1x - f1Dot * tx), f1y = c1b * (t1y - f1Dot * ty), f1z = c1b * (t1z - f1Dot * tz);
      m00 += f0x * f0x + f0y * f0y + f0z * f0z;
      m01 += f0x * f1x + f0y * f1y + f0z * f1z;
      m11 += f1x * f1x + f1y * f1y + f1z * f1z;
      b0 += rpx * f0x + rpy * f0y + rpz * f0z;
      b1 += rpx * f1x + rpy * f1y + rpz * f1z;
    };
    const stride = Math.max(1, ((i1 - i0) / 16) | 0);
    for (let k = i0 + 1; k < i1; k += stride) {
      const vk = V[k], vkl = Math.hypot(vk[0], vk[1], vk[2]);
      if (vkl > 1e-12) addNormalSample((S[k] - S[i0]) * invD, P[k][0], P[k][1], P[k][2], vk[0] / vkl, vk[1] / vkl, vk[2] / vkl);
    }
    const det = m00 * m11 - m01 * m01;
    if (det > 1e-18 * m00 * m11) {
      const ch0 = (m11 * b0 - m01 * b1) / det;
      const ch1 = (m00 * b1 - m01 * b0) / det;
      if (ch0 > 0.1 * chord && ch0 < 0.7 * chord && ch1 > 0.1 * chord && ch1 < 0.7 * chord) { h0 = ch0; h1 = ch1; }
    }
    const q1x = p0x + h0 * t0x, q1y = p0y + h0 * t0y, q1z = p0z + h0 * t0z;
    const q2x = p1x - h1 * t1x, q2y = p1y - h1 * t1y, q2z = p1z - h1 * t1z;
    let maxE2 = 0;
    // Measure true 3D geometric distance to the cubic Bezier via 2 Newton parameter projection steps
    // so tangential speed differences between chord-length Hermite and Bezier never trigger false splits.
    const checkPt = (uInit: number, sx: number, sy: number, sz: number): boolean => {
      let u = uInit;
      let dx = 0, dy = 0, dz = 0;
      for (let it = 0; it < 2; it++) {
        const om = 1 - u, u2 = u * u, om2 = om * om;
        const k0 = om2 * om, k1 = 3 * om2 * u, k2 = 3 * om * u2, k3 = u2 * u;
        dx = k0 * p0x + k1 * q1x + k2 * q2x + k3 * p1x - sx;
        dy = k0 * p0y + k1 * q1y + k2 * q2y + k3 * p1y - sy;
        dz = k0 * p0z + k1 * q1z + k2 * q2z + k3 * p1z - sz;
        const e2 = dx * dx + dy * dy + dz * dz;
        if (e2 <= tolC2) { if (e2 > maxE2) maxE2 = e2; return true; }
        const d0 = -3 * om2, d1 = 3 * om * (1 - 3 * u), d2 = 3 * u * (2 - 3 * u), d3 = 3 * u2;
        const bx = d0 * p0x + d1 * q1x + d2 * q2x + d3 * p1x;
        const by = d0 * p0y + d1 * q1y + d2 * q2y + d3 * p1y;
        const bz = d0 * p0z + d1 * q1z + d2 * q2z + d3 * p1z;
        const b2 = bx * bx + by * by + bz * bz;
        if (!(b2 > 1e-24)) break;
        const du = (dx * bx + dy * by + dz * bz) / b2;
        u = clamp(u - du, 0, 1);
      }
      const om = 1 - u, u2 = u * u, om2 = om * om;
      const k0 = om2 * om, k1 = 3 * om2 * u, k2 = 3 * om * u2, k3 = u2 * u;
      dx = k0 * p0x + k1 * q1x + k2 * q2x + k3 * p1x - sx;
      dy = k0 * p0y + k1 * q1y + k2 * q2y + k3 * p1y - sy;
      dz = k0 * p0z + k1 * q1z + k2 * q2z + k3 * p1z - sz;
      const e2 = dx * dx + dy * dy + dz * dz;
      if (e2 > maxE2) maxE2 = e2;
      return e2 <= tolC2;
    };
    for (let k = i0 + 1; k < i1; k++) if (!checkPt((S[k] - S[i0]) * invD, P[k][0], P[k][1], P[k][2])) return null;
    for (let k = i0; k < i1; k++) if (!checkPt((0.5 * (S[k] + S[k + 1]) - S[i0]) * invD, midX[k], midY[k], midZ[k])) return null;
    return { q1: [q1x, q1y, q1z], q2: [q2x, q2y, q2z], err2: maxE2 };
  };
  const cp: P3[] = [P[0]], knots = [0, 0, 0, 0], spanU: number[] = [0];
  let i0 = 0, spans = 0, worstErr2 = 0;
  const invTotal = 1 / sSpan;
  while (i0 < M) {
    let bestI1 = i0 + 1, bestFit = testMerge(i0, i0 + 1);
    if (!bestFit) return snapped;
    // Grow span exponentially then binary-search exact largest valid i1.
    let step = 2, hiFail = -1;
    while (i0 + step <= M) {
      const cand = testMerge(i0, i0 + step);
      if (cand) { bestI1 = i0 + step; bestFit = cand; step *= 2; }
      else { hiFail = i0 + step; break; }
    }
    let loOk = bestI1, hi = hiFail > 0 ? hiFail - 1 : M;
    while (loOk < hi) {
      const mid = (loOk + hi + 1) >> 1;
      const cand = testMerge(i0, mid);
      if (cand) { loOk = mid; bestI1 = mid; bestFit = cand; }
      else hi = mid - 1;
    }
    if (bestFit.err2 > worstErr2) worstErr2 = bestFit.err2;
    cp.push(bestFit.q1, bestFit.q2, P[bestI1]);
    spans++;
    if (spans > 128) return snapped;
    if (bestI1 < M) {
      const u = (S[bestI1] - sStart) * invTotal;
      if (!(u > knots[knots.length - 1] && u < 1)) return snapped;
      knots.push(u, u, u);
      spanU.push(u);
    }
    i0 = bestI1;
  }
  knots.push(1, 1, 1, 1);
  spanU.push(1);
  const curve = makeCurve('march', 3, knots, cp);
  const evInto = (t: number, out: Float64Array | number[]): void => {
    const tc = clamp(t, 0, 1);
    let lo = 0, hi = spans - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (spanU[mid] <= tc) lo = mid; else hi = mid - 1; }
    const u0 = spanU[lo], u1 = spanU[lo + 1], u = u1 > u0 ? (tc - u0) / (u1 - u0) : 0;
    const om = 1 - u, u2 = u * u, om2 = om * om;
    const k0 = om2 * om, k1 = 3 * om2 * u, k2 = 3 * om * u2, k3 = u2 * u;
    const base = lo * 3, c0 = cp[base], c1 = cp[base + 1], c2 = cp[base + 2], c3 = cp[base + 3];
    out[0] = k0 * c0[0] + k1 * c1[0] + k2 * c2[0] + k3 * c3[0];
    out[1] = k0 * c0[1] + k1 * c1[1] + k2 * c2[1] + k3 * c3[1];
    out[2] = k0 * c0[2] + k1 * c1[2] + k2 * c2[2] + k3 * c3[2];
  };
  const evalFn = ((u: number): P3 => {
    const out: P3 = [0, 0, 0];
    evInto(u, out);
    return out;
  }) as ((u: number) => P3) & { into?: (u: number, out: Float64Array | number[]) => void };
  evalFn.into = evInto;
  marchedCurveMeta.set(curve, { maxErr: Math.sqrt(worstErr2), rawAt: snapped.at, rawT0: snapped.t0, rawT1: snapped.t1 });
  return { kind: 'param', at: evalFn, t0: 0, t1: 1, src: curve };
}
/** Where the edge k meets g's surface, near x (within r of it, along k); null if it does not, to rounding. */
function edgeCrossing(k: Curve3, g: GFace, x: P3, r: number, tol: number): P3 | null {
  if (!boxNear(g, x, r)) return null;
  const N = 32; let u0 = 0, d0 = Infinity;
  for (let i = 0; i <= N; i++) { const d = dist(pointOf(k, i / N), x); if (d < d0) { d0 = d; u0 = i / N; } }
  if (d0 > r + dist(pointOf(k, 1 / N), pointOf(k, 0))) return null;
  let lo = Math.max(0, u0 - 1 / N), hi = Math.min(1, u0 + 1 / N);
  for (let it = 0; it < 80 && hi - lo > 1e-15; it++) { const m1 = lo + (hi - lo) * 0.382, m2 = lo + (hi - lo) * 0.618; if (dist(pointOf(k, m1), x) < dist(pointOf(k, m2), x)) hi = m2; else lo = m1; }
  u0 = (lo + hi) / 2;
  if (dist(pointOf(k, u0), x) > r) return null;
  const h = 1e-6, speed = dist(pointOf(k, Math.min(1, u0 + h)), pointOf(k, Math.max(0, u0 - h))) / (Math.min(1, u0 + h) - Math.max(0, u0 - h));
  if (!(speed > 0)) return null;
  const off = (u: number) => offSurface(g, pointOf(k, u), Infinity);
  lo = Math.max(0, u0 - 2 * r / speed); hi = Math.min(0 + 1, u0 + 2 * r / speed);
  // (An edge lying on that surface — a face's edge in the plane it is cut by — crosses it nowhere in particular.)
  if (off(lo) <= tol && off(hi) <= tol) return null;
  for (let it = 0; it < 100 && hi - lo > 1e-16; it++) { const m1 = lo + (hi - lo) * 0.382, m2 = lo + (hi - lo) * 0.618; if (off(m1) < off(m2)) hi = m2; else lo = m1; }
  const u = (lo + hi) / 2, c = pointOf(k, u);
  return off(u) <= tol && dist(c, x) <= r ? c : null;
}
const boxNear = (f: GFace, x: P3, r: number) => [0, 1, 2].every(i => x[i] >= f.min[i] - r && x[i] <= f.max[i] + r);
function cutDistance(g: CurveSegment2, p: XY): number {
  if (g.kind === 'line') { const d = [g.b[0] - g.a[0], g.b[1] - g.a[1]], l2 = dot2(d, d), t = l2 ? clamp(((p[0] - g.a[0]) * d[0] + (p[1] - g.a[1]) * d[1]) / l2, 0, 1) : 0; return Math.hypot(p[0] - g.a[0] - d[0] * t, p[1] - g.a[1] - d[1] * t); }
  if (g.kind === 'arc') {
    const a = Math.atan2(p[1] - g.c[1], p[0] - g.c[0]), lo = Math.min(g.t0, g.t0 + g.sweep), rel = ((a - lo) % TWO_PI + TWO_PI) % TWO_PI;
    if (rel <= Math.abs(g.sweep)) return Math.abs(dist2(p, g.c) - g.r);
    const e0 = segAtAny(g, 0), e1 = segAtAny(g, 1); return Math.min(dist2(e0, p), dist2(e1, p));
  }
  return Infinity;
}

interface CurvePolyInfo {
  readonly seg: Extract<CurveSegment2, { kind: 'curve' }>;
  readonly pts: Float64Array;
  readonly length: number;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly maxChord: number;
  readonly rank: number;
  readonly origIdx: number;
}

function buildCurvePolyInfo(g: Extract<CurveSegment2, { kind: 'curve' }>, origIdx: number): CurvePolyInfo {
  const pts = new Float64Array(130);
  const p0 = segAtAny(g, 0);
  let px = p0[0], py = p0[1];
  pts[0] = px; pts[1] = py;
  let x0 = px, y0 = py, x1 = px, y1 = py;
  let L = 0, maxChord = 0;
  for (let i = 1; i <= 64; i++) {
    const q = segAtAny(g, i / 64), qx = q[0], qy = q[1];
    pts[i * 2] = qx; pts[i * 2 + 1] = qy;
    if (qx < x0) x0 = qx; if (qx > x1) x1 = qx;
    if (qy < y0) y0 = qy; if (qy > y1) y1 = qy;
    const ch = Math.hypot(qx - px, qy - py);
    L += ch;
    if (ch > maxChord) maxChord = ch;
    px = qx; py = qy;
  }
  const rank = ((g as { exact?: boolean }).exact ? 4 : 0) + ((g as { srcCurve?: Curve }).srcCurve ? 2 : 0) + (g.src ? 1 : 0);
  return { seg: g, pts, length: L, x0, y0, x1, y1, maxChord, rank, origIdx };
}

/** Exact threshold predicate equivalent to `curveDistance(info.seg, p) <= limit` using cached 65-sample polyline + AABB. */
function curveDistanceWithin(info: CurvePolyInfo, px: number, py: number, limit: number): boolean {
  const pad = limit + info.maxChord;
  if (px < info.x0 - pad || px > info.x1 + pad || py < info.y0 - pad || py > info.y1 + pad) return false;
  const pts = info.pts;
  const lim2 = limit * limit;
  let bestI = 0, d0Sq = Infinity;
  for (let i = 0; i <= 64; i++) {
    const dx = pts[i * 2] - px, dy = pts[i * 2 + 1] - py;
    const d2 = dx * dx + dy * dy;
    if (d2 < d0Sq) {
      d0Sq = d2;
      bestI = i;
    }
  }
  if (d0Sq <= lim2) return true;
  if (d0Sq > pad * pad) return false;
  const g = info.seg;
  const d = (u: number) => { const q = segAtAny(g, u); return Math.hypot(q[0] - px, q[1] - py); };
  const u0 = bestI / 64;
  let lo = Math.max(0, u0 - 1 / 64), hi = Math.min(1, u0 + 1 / 64);
  for (let it = 0; it < 60; it++) { const m1 = lo + (hi - lo) * 0.382, m2 = lo + (hi - lo) * 0.618; if (d(m1) < d(m2)) hi = m2; else lo = m1; }
  return Math.min(Math.sqrt(d0Sq), d((lo + hi) / 2)) <= limit;
}

export function dedupeCuts(cuts: CurveSegment2[], tol: number, planar = false): CurveSegment2[] {
  if (cuts.length <= 1) return cuts.slice();
  const eps = booleanTolerancesFromBase(tol).curveSnapTol;
  const exact: CurveSegment2[] = [];
  const curveInfos: CurvePolyInfo[] = [];
  const infoByCurve = new Map<CurveSegment2, CurvePolyInfo>();
  for (let i = 0; i < cuts.length; i++) {
    const g = cuts[i];
    if (g.kind === 'curve') {
      const info = buildCurvePolyInfo(g, i);
      curveInfos.push(info);
      infoByCurve.set(g, info);
    } else {
      exact.push(g);
    }
  }
  let exactBoxes: Float64Array | null = null;
  if (exact.length > 0 && curveInfos.length > 0) {
    exactBoxes = new Float64Array(exact.length * 4);
    for (let ei = 0; ei < exact.length; ei++) {
      const e = exact[ei], o = ei * 4;
      if (e.kind === 'line') {
        exactBoxes[o] = Math.min(e.a[0], e.b[0]) - eps;
        exactBoxes[o + 1] = Math.min(e.a[1], e.b[1]) - eps;
        exactBoxes[o + 2] = Math.max(e.a[0], e.b[0]) + eps;
        exactBoxes[o + 3] = Math.max(e.a[1], e.b[1]) + eps;
      } else if (e.kind === 'arc') {
        const r = Math.abs(e.r) + eps;
        exactBoxes[o] = e.c[0] - r;
        exactBoxes[o + 1] = e.c[1] - r;
        exactBoxes[o + 2] = e.c[0] + r;
        exactBoxes[o + 3] = e.c[1] + r;
      }
    }
  }
  const at = (g: CurveSegment2, u: number) => segAtAny(g, u);
  const same = (g: CurveSegment2, h: CurveSegment2) => {
    const d = (x: XY, y: XY) => dist2(x, y) <= eps;
    return d(at(g, 0.5), at(h, 0.5)) && ((d(at(g, 0), at(h, 0)) && d(at(g, 1), at(h, 1))) || (d(at(g, 0), at(h, 1)) && d(at(g, 1), at(h, 0))));
  };
  const apart = (gi: CurvePolyInfo, hi: CurvePolyInfo) => {
    const gp = gi.pts;
    return curveDistanceWithin(hi, gp[0], gp[1], tol)
      && curveDistanceWithin(hi, gp[32], gp[33], tol)
      && curveDistanceWithin(hi, gp[64], gp[65], tol)
      && curveDistanceWithin(hi, gp[96], gp[97], tol)
      && curveDistanceWithin(hi, gp[128], gp[129], tol);
  };
  const quartersWithin = (gi: CurvePolyInfo, hi: CurvePolyInfo) => {
    const gp = gi.pts;
    return curveDistanceWithin(hi, gp[0], gp[1], eps)
      && curveDistanceWithin(hi, gp[32], gp[33], eps)
      && curveDistanceWithin(hi, gp[64], gp[65], eps)
      && curveDistanceWithin(hi, gp[96], gp[97], eps)
      && curveDistanceWithin(hi, gp[128], gp[129], eps);
  };
  return cuts.filter((g, i) => {
    if (g.kind === 'curve') {
      if (exact.length && exactBoxes) {
        let allOnExact = true;
        for (let ti = 0; ti < INNER_TENTHS.length; ti++) {
          const p = at(g, INNER_TENTHS[ti]), px = p[0], py = p[1];
          let hit = false;
          for (let ei = 0; ei < exact.length; ei++) {
            const o = ei * 4;
            if (px < exactBoxes[o] || px > exactBoxes[o + 2] || py < exactBoxes[o + 1] || py > exactBoxes[o + 3]) continue;
            if (cutDistance(exact[ei], p) <= eps) { hit = true; break; }
          }
          if (!hit) { allOnExact = false; break; }
        }
        if (allOnExact) return false;
      }
      const gi = infoByCurve.get(g)!;
      const lg = gi.length;
      for (let ci = 0; ci < curveInfos.length; ci++) {
        const hi = curveInfos[ci];
        if (hi === gi) continue;
        if (hi.length > lg + eps && quartersWithin(gi, hi)) return false;
        if (planar && Math.abs(hi.length - lg) <= eps && (hi.rank > gi.rank || (hi.rank === gi.rank && hi.origIdx < i)) && apart(gi, hi)) return false;
      }
      return true;
    }
    for (let j = 0; j < i; j++) {
      const h = cuts[j];
      if (h.kind !== 'curve' && same(h, g)) return false;
    }
    return true;
  });
}

/** Whether the meridian point (ρ, h) lies at an end of a revolution patch's profile. */
function isAtRevolutionProfileEdge(R: Revolution, rho: number, h: number, curveSnapTol: number): boolean {
  if (!R.patch) return false;
  const pr = R.profile, P = R.patch;
  if (pr.kind === 'line') {
    const L = dist2(pr.q, pr.p);
    const s = ((rho - pr.p[0]) * (pr.q[0] - pr.p[0]) + (h - pr.p[1]) * (pr.q[1] - pr.p[1])) / (L * L);
    return Math.abs(s - P.s0) * L <= curveSnapTol || Math.abs(s - P.s1) * L <= curveSnapTol;
  }
  const a = Math.atan2(h - pr.c[1], rho - pr.c[0]);
  const near = (x: number) => Math.abs(((a - x) % TWO_PI + 3 * Math.PI) % TWO_PI - Math.PI) * pr.r <= curveSnapTol;
  return near(P.s0) || near(P.s1);
}
