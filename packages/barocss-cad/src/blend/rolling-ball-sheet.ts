import { surfaceD1Into, surfaceDomain, surfaceEvaluatorInto } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, subScaled, dotSub, clamp, neg, triCross, unitCross, midpoint3, div3, lenSq, reject3, clone3 } from '../core/vec3.js';
import type { AnalyticSurfaceDescriptor } from '../brep/brep-core.js';
import type { Point, Surface, XY } from '../types.js';

/** A face's surface, ready to evaluate: clamped to its domain, its outward side `sense`. */
/** `pu`, `pv`: the surface closes on itself that way (a full turn): there the parameter wraps round its seam. */
export interface Sheet { readonly S: Surface; readonly at: (u: number, v: number) => Point; readonly atInto?: (u: number, v: number, out: Float64Array | number[]) => void; readonly d1Into?: (u: number, v: number, out: Float64Array | number[]) => boolean; readonly u0: number; readonly u1: number; readonly v0: number; readonly v1: number; readonly sense: number; readonly hu: number; readonly hv: number; readonly pu: boolean; readonly pv: boolean; /** Original proven carrier normal, when supplied by the narrow quarter-Sweep path. */ readonly normalAt?: (point: Point) => Point | undefined }
const _rbD1 = new Float64Array(9), _rbNormD1 = new Float64Array(9), _rbNormOut = new Float64Array(3), _rbP0 = new Float64Array(3), _rbP1 = new Float64Array(3), _rbP2 = new Float64Array(3);
const _rbCornerNudges: readonly number[] = [1e-3, 1e-2, 5e-2, 1e-1];
const _offA = new Float64Array(3), _offB = new Float64Array(3), _offP = new Float64Array(3), _offM = new Float64Array(3);
const _stA = new Float64Array(20), _stStep = new Float64Array(4);

export function sheetOf(S: Surface, sense: 'forward' | 'reversed', analytic?: AnalyticSurfaceDescriptor): Sheet {
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(S), P = S.controlPoints, W = S.weights;
  let size = 1; for (const row of P) for (const q of row) for (const x of q) size = Math.max(size, Math.abs(x));
  const same = (a: readonly number[], b: readonly number[]) => dist(a, b) <= 1e-9 * size;
  const pu = P[0].every((q, j) => same(q, P[P.length - 1][j]) && W[0][j] === W[P.length - 1][j]), pv = P.every((row, i) => same(row[0], row[row.length - 1]) && W[i][0] === W[i][row.length - 1]);
  const evInto = surfaceEvaluatorInto(S), tmp = new Float64Array(3);
  const wrap = (x: number, a: number, b: number) => {
    if (!Number.isFinite(x)) return a;
    const span = b - a;
    if (!(span > 0)) return a;
    const w = a + ((((x - a) % span) + span) % span);
    return w < a ? a : w > b ? b : w;
  };
  const clampDomain = (x: number, a: number, b: number) => {
    if (!Number.isFinite(x)) return 0.5 * (a + b);
    return x < a ? a : x > b ? b : x;
  };
  const atInto = (u: number, v: number, out: Float64Array | number[]) =>
    evInto(pu ? wrap(u, u0, u1) : clampDomain(u, u0, u1), pv ? wrap(v, v0, v1) : clampDomain(v, v0, v1), out);
  const at = (u: number, v: number): Point => { atInto(u, v, tmp); return clone3(tmp); };
  let d1Fn: ((u: number, v: number, out: Float64Array | number[]) => boolean) | null = null;
  const getD1 = (): ((u: number, v: number, out: Float64Array | number[]) => boolean) => {
    if (!d1Fn) {
      const raw = surfaceD1Into(S);
      d1Fn = pu || pv
        ? (u, v, out) => {
          const wu = pu ? wrap(u, u0, u1) : u, wv = pv ? wrap(v, v0, v1) : v;
          if ((pu && wu === u0) || (pv && wv === v0)) return false;
          return raw(wu, wv, out);
        }
        : raw;
    }
    return d1Fn;
  };
  let normalAt: ((point: Point) => Point | undefined) | undefined;
  if (analytic?.kind === 'plane') {
    normalAt = () => analytic.normal;
  } else if (analytic && (analytic.kind === 'cylinder' || analytic.kind === 'sphere' || analytic.kind === 'torus')) {
    const rawNormal = analytic.kind === 'cylinder'
      ? (p: Point): Point | undefined => {
        const rad = reject3(sub(p, analytic.origin), analytic.axis);
        const l = len(rad);
        return l > 1e-12 ? scale(rad, analytic.outward / l) : undefined;
      }
      : analytic.kind === 'sphere'
        ? (p: Point): Point | undefined => {
          const d = sub(p, analytic.center);
          const l = len(d);
          return l > 1e-12 ? scale(d, analytic.outward / l) : undefined;
        }
        : (p: Point): Point | undefined => {
          const d = sub(p, analytic.center);
          const rad = reject3(d, analytic.axis);
          const rl = len(rad);
          if (!(rl > 1e-12)) return undefined;
          const tubeVec = subScaled(d, rad, analytic.majorRadius / rl);
          const tl = len(tubeVec);
          return tl > 1e-12 ? scale(tubeVec, analytic.outward / tl) : undefined;
        };
    // Verify analytic carrier normal sign & alignment once at an irrational interior point (avoiding C0 knots at 0.25/0.5/0.75).
    const um = u0 + 0.37 * (u1 - u0), vm = v0 + 0.41 * (v1 - v0);
    const probe = new Float64Array(9);
    if (getD1()(um, vm, probe)) {
      const nAn = rawNormal([probe[0], probe[1], probe[2]]);
      const cr = cross([probe[3], probe[4], probe[5]], [probe[6], probe[7], probe[8]]);
      const cl = len(cr);
      if (nAn && cl > 1e-12) {
        const ss = sense === 'forward' ? 1 : -1;
        if (dot(nAn, scale(cr, ss / cl)) > 1 - 1e-4) normalAt = rawNormal;
      }
    }
  }
  return { S, at, atInto, get d1Into() { return getD1(); }, u0, u1, v0, v1, sense: sense === 'forward' ? 1 : -1, hu: 1e-6 * (u1 - u0), hv: 1e-6 * (v1 - v0), pu, pv, ...(normalAt ? { normalAt } : {}) };
}
export const clampU = (s: Sheet, u: number) => {
  if (!Number.isFinite(u)) return 0.5 * (s.u0 + s.u1);
  return s.pu ? u : Math.min(s.u1, Math.max(s.u0, u));
};
export const clampV = (s: Sheet, v: number) => {
  if (!Number.isFinite(v)) return 0.5 * (s.v0 + s.v1);
  return s.pv ? v : Math.min(s.v1, Math.max(s.v0, v));
};
function sheetRawAtInto(s: Sheet, u: number, v: number, out: Float64Array): void {
  if (s.atInto) s.atInto(u, v, out);
  else { const q = s.at(u, v); out[0] = q[0]; out[1] = q[1]; out[2] = q[2]; }
}
/** Zero-alloc finite-difference point + first partials into `out[0..8]` matching the established central/one-sided stencil.
 * Evaluates the u-shifted samples before (uu, vv) and the v-shifted samples after (uu, vv) so surfaceEvaluatorInto
 * reuses its cached v-basis across the first 3 calls and its cached u-basis across the last 3 calls (6 vs 7 basisInto calls). */
function sheetD1Into(s: Sheet, u: number, v: number, out: Float64Array): void {
  const uu = clampU(s, u), vv = clampV(s, v);
  
  const hu = s.hu, inv2hu = 1 / (2 * hu);
  if (!s.pu && uu - hu < s.u0) {
    const u1 = Math.min(s.u1, uu + hu), u2 = Math.min(s.u1, uu + 2 * hu);
    sheetRawAtInto(s, u1, vv, _rbP1); sheetRawAtInto(s, u2, vv, _rbP2); sheetRawAtInto(s, uu, vv, _rbP0);
    out[3] = (-3 * _rbP0[0] + 4 * _rbP1[0] - _rbP2[0]) * inv2hu;
    out[4] = (-3 * _rbP0[1] + 4 * _rbP1[1] - _rbP2[1]) * inv2hu;
    out[5] = (-3 * _rbP0[2] + 4 * _rbP1[2] - _rbP2[2]) * inv2hu;
  } else if (!s.pu && uu + hu > s.u1) {
    const u1 = Math.max(s.u0, uu - hu), u2 = Math.max(s.u0, uu - 2 * hu);
    sheetRawAtInto(s, u1, vv, _rbP1); sheetRawAtInto(s, u2, vv, _rbP2); sheetRawAtInto(s, uu, vv, _rbP0);
    out[3] = (3 * _rbP0[0] - 4 * _rbP1[0] + _rbP2[0]) * inv2hu;
    out[4] = (3 * _rbP0[1] - 4 * _rbP1[1] + _rbP2[1]) * inv2hu;
    out[5] = (3 * _rbP0[2] - 4 * _rbP1[2] + _rbP2[2]) * inv2hu;
  } else {
    const up = s.pu ? uu + hu : Math.min(s.u1, uu + hu), um = s.pu ? uu - hu : Math.max(s.u0, uu - hu);
    sheetRawAtInto(s, up, vv, _rbP1); sheetRawAtInto(s, um, vv, _rbP2); sheetRawAtInto(s, uu, vv, _rbP0);
    out[3] = (_rbP1[0] - _rbP2[0]) * inv2hu;
    out[4] = (_rbP1[1] - _rbP2[1]) * inv2hu;
    out[5] = (_rbP1[2] - _rbP2[2]) * inv2hu;
  }
  out[0] = _rbP0[0]; out[1] = _rbP0[1]; out[2] = _rbP0[2];
  const hv = s.hv, inv2hv = 1 / (2 * hv);
  if (!s.pv && vv - hv < s.v0) {
    const v1 = Math.min(s.v1, vv + hv), v2 = Math.min(s.v1, vv + 2 * hv);
    sheetRawAtInto(s, uu, v1, _rbP1); sheetRawAtInto(s, uu, v2, _rbP2);
    out[6] = (-3 * _rbP0[0] + 4 * _rbP1[0] - _rbP2[0]) * inv2hv;
    out[7] = (-3 * _rbP0[1] + 4 * _rbP1[1] - _rbP2[1]) * inv2hv;
    out[8] = (-3 * _rbP0[2] + 4 * _rbP1[2] - _rbP2[2]) * inv2hv;
  } else if (!s.pv && vv + hv > s.v1) {
    const v1 = Math.max(s.v0, vv - hv), v2 = Math.max(s.v0, vv - 2 * hv);
    sheetRawAtInto(s, uu, v1, _rbP1); sheetRawAtInto(s, uu, v2, _rbP2);
    out[6] = (3 * _rbP0[0] - 4 * _rbP1[0] + _rbP2[0]) * inv2hv;
    out[7] = (3 * _rbP0[1] - 4 * _rbP1[1] + _rbP2[1]) * inv2hv;
    out[8] = (3 * _rbP0[2] - 4 * _rbP1[2] + _rbP2[2]) * inv2hv;
  } else {
    const vp = s.pv ? vv + hv : Math.min(s.v1, vv + hv), vm = s.pv ? vv - hv : Math.max(s.v0, vv - hv);
    sheetRawAtInto(s, uu, vp, _rbP1); sheetRawAtInto(s, uu, vm, _rbP2);
    out[6] = (_rbP1[0] - _rbP2[0]) * inv2hv;
    out[7] = (_rbP1[1] - _rbP2[1]) * inv2hv;
    out[8] = (_rbP1[2] - _rbP2[2]) * inv2hv;
  }
}
export function pointOn(s: Sheet, u: number, v: number): Point { return s.at(clampU(s, u), clampV(s, v)); }
function sheetNormalComponentsInto(s: Sheet, uu: number, vv: number, outPoint: Float64Array, outNormal: Float64Array): void {
  sheetD1Into(s, uu, vv, outPoint);
  let sux = outPoint[3], suy = outPoint[4], suz = outPoint[5];
  let svx = outPoint[6], svy = outPoint[7], svz = outPoint[8];
  let nx = suy * svz - suz * svy, ny = suz * svx - sux * svz, nz = sux * svy - suy * svx;
  const u2 = sux * sux + suy * suy + suz * suz;
  const v2 = svx * svx + svy * svy + svz * svz;
  let n2 = nx * nx + ny * ny + nz * nz;
  if (!(n2 > 1e-12 * u2 * v2 && n2 > 1e-40)) {
    // At singular SubD crease corners (collinear du, dv), finite differences vanish or flip sign;
    // step slightly inward to read the interior limit normal while preserving outPoint[0..2].
    const dirU = uu > (s.u0 + s.u1) * 0.5 ? -1 : 1;
    const dirV = vv > (s.v0 + s.v1) * 0.5 ? -1 : 1;
    const spanU = s.u1 - s.u0, spanV = s.v1 - s.v0;
    for (let i = 0; i < _rbCornerNudges.length; i++) {
      const k = _rbCornerNudges[i];
      const nu = clampU(s, uu + dirU * k * spanU);
      const nv = clampV(s, vv + dirV * k * spanV);
      sheetD1Into(s, nu, nv, _rbNormD1);
      sux = _rbNormD1[3]; suy = _rbNormD1[4]; suz = _rbNormD1[5];
      svx = _rbNormD1[6]; svy = _rbNormD1[7]; svz = _rbNormD1[8];
      const cnx = suy * svz - suz * svy, cny = suz * svx - sux * svz, cnz = sux * svy - suy * svx;
      const cu2 = sux * sux + suy * suy + suz * suz;
      const cv2 = svx * svx + svy * svy + svz * svz;
      const cn2 = cnx * cnx + cny * cny + cnz * cnz;
      if (cn2 > 1e-12 * cu2 * cv2 && cn2 > 1e-40) {
        nx = cnx; ny = cny; nz = cnz; n2 = cn2;
        break;
      }
    }
  }
  const l = Math.sqrt(n2) || 1, ss = s.sense;
  outNormal[0] = (nx / l) * ss;
  outNormal[1] = (ny / l) * ss;
  outNormal[2] = (nz / l) * ss;
}

/** The outward unit normal. */
export function normalOn(s: Sheet, u: number, v: number): Point {
  const uu = clampU(s, u), vv = clampV(s, v);
  if (s.normalAt) {
    const own = s.normalAt(s.at(uu, vv));
    if (own) return own;
  }
  sheetNormalComponentsInto(s, uu, vv, _rbD1, _rbNormOut);
  return clone3(_rbNormOut);
}
const _invertGridCache = new WeakMap<Sheet, Float64Array>();
function invertSeedGrid(s: Sheet): Float64Array {
  let grid = _invertGridCache.get(s);
  if (!grid) {
    grid = new Float64Array(25 * 25 * 3);
    const u0 = s.u0, duSpan = s.u1 - u0, v0 = s.v0, dvSpan = s.v1 - v0;
    let idx = 0;
    for (let i = 0; i <= 24; i++) {
      const uu = u0 + duSpan * i / 24;
      for (let j = 0; j <= 24; j++) {
        const vv = v0 + dvSpan * j / 24;
        sheetRawAtInto(s, uu, vv, _rbP0);
        grid[idx++] = _rbP0[0];
        grid[idx++] = _rbP0[1];
        grid[idx++] = _rbP0[2];
      }
    }
    _invertGridCache.set(s, grid);
  }
  return grid;
}
/** (u, v) of the surface point nearest x: from `hint`, else the nearest of a 24 × 24 grid; Gauss–Newton. */
export function invertOn(s: Sheet, x: Point, hint?: XY): XY {
  const x0 = x[0], x1 = x[1], x2 = x[2];
  let u = clampU(s, hint?.[0] ?? 0), v = clampV(s, hint?.[1] ?? 0);
  if (!Number.isFinite(x0) || !Number.isFinite(x1) || !Number.isFinite(x2)) return [u, v];
  if (!hint) {
    const grid = invertSeedGrid(s);
    let best = Infinity, bestI = -1, bestJ = -1, idx = 0;
    for (let i = 0; i <= 24; i++) {
      for (let j = 0; j <= 24; j++) {
        const dx = grid[idx++] - x0, dy = grid[idx++] - x1, dz = grid[idx++] - x2;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < best) { best = d2; bestI = i; bestJ = j; }
      }
    }
    if (bestI >= 0) {
      u = s.u0 + (s.u1 - s.u0) * bestI / 24;
      v = s.v0 + (s.v1 - s.v0) * bestJ / 24;
    }
  }
  const tolU = 1e-15 * (s.u1 - s.u0 + 1), tolV = 1e-15 * (s.v1 - s.v0 + 1);
  for (let k = 0; k < 40; k++) {
    const uu = clampU(s, u), vv = clampV(s, v);
    if (!(s.d1Into && s.d1Into(uu, vv, _rbD1))) sheetD1Into(s, uu, vv, _rbD1);
    const ex = x0 - _rbD1[0], ey = x1 - _rbD1[1], ez = x2 - _rbD1[2];
    const sux = _rbD1[3], suy = _rbD1[4], suz = _rbD1[5];
    const svx = _rbD1[6], svy = _rbD1[7], svz = _rbD1[8];
    const g11 = sux * sux + suy * suy + suz * suz;
    const g12 = sux * svx + suy * svy + suz * svz;
    const g22 = svx * svx + svy * svy + svz * svz;
    const r1 = sux * ex + suy * ey + suz * ez;
    const r2 = svx * ex + svy * ey + svz * ez;
    const det = g11 * g22 - g12 * g12;
    let du: number, dv: number;
    if (Math.abs(det) > 1e-12 * g11 * g22 && Math.abs(det) > 1e-300) {
      du = (g22 * r1 - g12 * r2) / det; dv = (g11 * r2 - g12 * r1) / det;
    } else if (g11 >= g22 && g11 > 1e-300) {
      du = r1 / g11; dv = 0;
    } else if (g22 > 1e-300) {
      du = 0; dv = r2 / g22;
    } else break;
    if (!Number.isFinite(du) || !Number.isFinite(dv)) break;
    const nextU = clampU(s, u + du), nextV = clampV(s, v + dv);
    if (!Number.isFinite(nextU) || !Number.isFinite(nextV)) break;
    u = nextU; v = nextV;
    if (Math.abs(du) <= tolU && Math.abs(dv) <= tolV) break;
  }
  return [u, v];
}

/** One rolling-ball station: the chain's point X and tangent t, the ball's centre and its contacts on A and B. */
export interface Station { readonly X: Point; readonly t: Point; readonly c: Point; readonly pA: Point; readonly pB: Point; readonly uvA: XY; readonly uvB: XY; readonly nA: Point; readonly nB: Point }
/** The ball's offset point from a face's (u, v): S + σ r n, written into `out[0..2]`. */
function offsetPointInto(s: Sheet, sigma: number, r: number, u: number, v: number, out: Float64Array): void {
  const uu = clampU(s, u), vv = clampV(s, v), sr = sigma * r;
  if (s.normalAt) {
    const p = s.at(uu, vv), own = s.normalAt(p);
    if (own) { out[0] = p[0] + own[0] * sr; out[1] = p[1] + own[1] * sr; out[2] = p[2] + own[2] * sr; return; }
  }
  sheetNormalComponentsInto(s, uu, vv, _rbD1, _rbNormOut);
  out[0] = _rbD1[0] + _rbNormOut[0] * sr; out[1] = _rbD1[1] + _rbNormOut[1] * sr; out[2] = _rbD1[2] + _rbNormOut[2] * sr;
}
/** The ball's offset point from a face's (u, v): S + σ r n. */
export function offsetPoint(s: Sheet, sigma: number, r: number, u: number, v: number): Point {
  offsetPointInto(s, sigma, r, u, v, _offA);
  return clone3(_offA);
}
/** Solve 4×4 augmented matrix in flat `a` (4×5 row-major) into `x[0..3]`; returns false when singular. */
function solve4Into(a: Float64Array, x: Float64Array): boolean {
  for (let k = 0; k < 4; k++) {
    let p = k, maxV = Math.abs(a[k * 5 + k]);
    for (let i = k + 1; i < 4; i++) {
      const v = Math.abs(a[i * 5 + k]);
      if (v > maxV) { maxV = v; p = i; }
    }
    if (!(maxV > 1e-300)) return false;
    if (p !== k) {
      const rk = k * 5, rp = p * 5;
      for (let j = k; j < 5; j++) { const tmp = a[rk + j]; a[rk + j] = a[rp + j]; a[rp + j] = tmp; }
    }
    const rk = k * 5, piv = a[rk + k];
    for (let i = k + 1; i < 4; i++) {
      const ri = i * 5, f = a[ri + k] / piv;
      for (let j = k; j < 5; j++) a[ri + j] -= f * a[rk + j];
    }
  }
  for (let i = 3; i >= 0; i--) {
    const ri = i * 5;
    let s = a[ri + 4];
    for (let j = i + 1; j < 4; j++) s -= a[ri + j] * x[j];
    x[i] = s / a[ri + i];
  }
  return true;
}
export const norm = (f: readonly number[]) => Math.hypot(...f);
/**
 * The ball of radius r touching A and B (σ = −1: inside the material, a convex edge; +1 outside, a concave one) whose
 * centre lies in the plane through X square to t, from the contacts' seeds; null when Newton does not converge.
 */
export function solveStation(A: Sheet, sA: number, B: Sheet, sB: number, r: number, X: Point, t: Point, seedA: XY, seedB: XY, size: number): Station | null {
  let q0 = clampU(A, seedA[0]), q1 = clampV(A, seedA[1]), q2 = clampU(B, seedB[0]), q3 = clampV(B, seedB[1]);
  const x0 = X[0], x1 = X[1], x2 = X[2], t0 = t[0], t1 = t[1], t2 = t[2];
  offsetPointInto(A, sA, r, q0, q1, _offA);
  offsetPointInto(B, sB, r, q2, q3, _offB);
  let f0 = _offA[0] - _offB[0], f1 = _offA[1] - _offB[1], f2 = _offA[2] - _offB[2];
  let f3 = (_offA[0] - x0) * t0 + (_offA[1] - x1) * t1 + (_offA[2] - x2) * t2;
  let fNorm = Math.hypot(f0, f1, f2, f3);
  const h0 = 10 * A.hu, h1 = 10 * A.hv, h2 = 10 * B.hu, h3 = 10 * B.hv, tol = 1e-12 * size;
  for (let it = 0; it < 40 && fNorm > tol; it++) {
    // Column 0: perturb q0 on A only (B cancels out identically).
    const p0 = clampU(A, q0 + h0), m0 = clampU(A, q0 - h0), span0 = p0 - m0;
    offsetPointInto(A, sA, r, p0, q1, _offP); offsetPointInto(A, sA, r, m0, q1, _offM);
    const d0x = _offP[0] - _offM[0], d0y = _offP[1] - _offM[1], d0z = _offP[2] - _offM[2];
    _stA[0] = d0x / span0; _stA[5] = d0y / span0; _stA[10] = d0z / span0; _stA[15] = (d0x * t0 + d0y * t1 + d0z * t2) / span0;
    // Column 1: perturb q1 on A only.
    const p1 = clampV(A, q1 + h1), m1 = clampV(A, q1 - h1), span1 = p1 - m1;
    offsetPointInto(A, sA, r, q0, p1, _offP); offsetPointInto(A, sA, r, q0, m1, _offM);
    const d1x = _offP[0] - _offM[0], d1y = _offP[1] - _offM[1], d1z = _offP[2] - _offM[2];
    _stA[1] = d1x / span1; _stA[6] = d1y / span1; _stA[11] = d1z / span1; _stA[16] = (d1x * t0 + d1y * t1 + d1z * t2) / span1;
    // Column 2: perturb q2 on B only (A and plane row cancel out identically).
    const p2 = clampU(B, q2 + h2), m2 = clampU(B, q2 - h2), span2 = p2 - m2;
    offsetPointInto(B, sB, r, p2, q3, _offP); offsetPointInto(B, sB, r, m2, q3, _offM);
    _stA[2] = (_offM[0] - _offP[0]) / span2; _stA[7] = (_offM[1] - _offP[1]) / span2; _stA[12] = (_offM[2] - _offP[2]) / span2; _stA[17] = 0;
    // Column 3: perturb q3 on B only.
    const p3 = clampV(B, q3 + h3), m3 = clampV(B, q3 - h3), span3 = p3 - m3;
    offsetPointInto(B, sB, r, q2, p3, _offP); offsetPointInto(B, sB, r, q2, m3, _offM);
    _stA[3] = (_offM[0] - _offP[0]) / span3; _stA[8] = (_offM[1] - _offP[1]) / span3; _stA[13] = (_offM[2] - _offP[2]) / span3; _stA[18] = 0;
    // RHS: -f
    _stA[4] = -f0; _stA[9] = -f1; _stA[14] = -f2; _stA[19] = -f3;
    if (!solve4Into(_stA, _stStep)) return null;
    const s0 = _stStep[0], s1 = _stStep[1], s2 = _stStep[2], s3 = _stStep[3];
    if (!Number.isFinite(s0) || !Number.isFinite(s1) || !Number.isFinite(s2) || !Number.isFinite(s3)) return null;
    // Damped: halve the step until the residual falls.
    let lambda = 1, nq0 = q0, nq1 = q1, nq2 = q2, nq3 = q3;
    let nf0 = f0, nf1 = f1, nf2 = f2, nf3 = f3, nfNorm = fNorm;
    for (let k = 0; k < 20; k++) {
      nq0 = clampU(A, q0 + lambda * s0); nq1 = clampV(A, q1 + lambda * s1);
      nq2 = clampU(B, q2 + lambda * s2); nq3 = clampV(B, q3 + lambda * s3);
      offsetPointInto(A, sA, r, nq0, nq1, _offA);
      offsetPointInto(B, sB, r, nq2, nq3, _offB);
      nf0 = _offA[0] - _offB[0]; nf1 = _offA[1] - _offB[1]; nf2 = _offA[2] - _offB[2];
      nf3 = (_offA[0] - x0) * t0 + (_offA[1] - x1) * t1 + (_offA[2] - x2) * t2;
      nfNorm = Math.hypot(nf0, nf1, nf2, nf3);
      if (nfNorm < fNorm) break;
      lambda *= 0.5;
    }
    if (!(nfNorm < fNorm)) break;
    q0 = nq0; q1 = nq1; q2 = nq2; q3 = nq3;
    f0 = nf0; f1 = nf1; f2 = nf2; f3 = nf3; fNorm = nfNorm;
  }
  if (!(fNorm <= 1e-9 * size)) return null;
  const uvA: XY = [q0, q1], uvB: XY = [q2, q3], pA = pointOn(A, q0, q1), pB = pointOn(B, q2, q3), nA = normalOn(A, q0, q1), nB = normalOn(B, q2, q3);
  return { X, t, c: addScaled(pA, nA, sA * r), pA, pB, uvA, uvB, nA, nB };
}

/**
 * Solve one chamfer contact p = S(u, v) in the normal plane through X square to t at exact chord distance d from X:
 * f0 = (S(u, v) − X)·t = 0, f1 = |S(u, v) − X| − d = 0, by damped 2×2 analytic Newton from `seed`.
 */
function solveChamferContact(S: Sheet, d: number, X: Point, t: Point, seed: XY, size: number): { p: Point; uv: XY; n: Point } | null {
  if (!(d > 0)) return null;
  let u = clampU(S, seed[0]), v = clampV(S, seed[1]);
  const x0 = X[0], x1 = X[1], x2 = X[2], t0 = t[0], t1 = t[1], t2 = t[2];
  sheetD1Into(S, u, v, _rbD1);
  const sdx = _rbD1[0] - x0, sdy = _rbD1[1] - x1, sdz = _rbD1[2] - x2;
  const seedLen = Math.hypot(sdx, sdy, sdz);
  let dx = sdx, dy = sdy, dz = sdz, dist = seedLen;
  if (!(dist > 1e-12 * d)) return null;
  let f0 = dx * t0 + dy * t1 + dz * t2;
  let f1 = dist - d;
  let fNorm = Math.hypot(f0, f1);
  const tol = 1e-12 * size;
  for (let it = 0; it < 40 && fNorm > tol; it++) {
    const sux = _rbD1[3], suy = _rbD1[4], suz = _rbD1[5];
    const svx = _rbD1[6], svy = _rbD1[7], svz = _rbD1[8];
    const invD = 1 / dist;
    const j00 = sux * t0 + suy * t1 + suz * t2;
    const j01 = svx * t0 + svy * t1 + svz * t2;
    const j10 = (dx * sux + dy * suy + dz * suz) * invD;
    const j11 = (dx * svx + dy * svy + dz * svz) * invD;
    const det = j00 * j11 - j01 * j10;
    if (!(Math.abs(det) > 1e-30)) return null;
    const du = (-f0 * j11 + f1 * j01) / det;
    const dv = (-j00 * f1 + j10 * f0) / det;
    if (!Number.isFinite(du) || !Number.isFinite(dv)) return null;
    let lambda = 1, nu = u, nv = v, ndx = dx, ndy = dy, ndz = dz, ndist = dist, nf0 = f0, nf1 = f1, nfNorm = fNorm;
    for (let k = 0; k < 20; k++) {
      nu = clampU(S, u + lambda * du); nv = clampV(S, v + lambda * dv);
      sheetD1Into(S, nu, nv, _rbD1);
      ndx = _rbD1[0] - x0; ndy = _rbD1[1] - x1; ndz = _rbD1[2] - x2;
      ndist = Math.hypot(ndx, ndy, ndz);
      if (ndist > 1e-12 * d) {
        nf0 = ndx * t0 + ndy * t1 + ndz * t2;
        nf1 = ndist - d;
        nfNorm = Math.hypot(nf0, nf1);
        if (nfNorm < fNorm) break;
      }
      lambda *= 0.5;
    }
    if (!(nfNorm < fNorm)) break;
    u = nu; v = nv; dx = ndx; dy = ndy; dz = ndz; dist = ndist; f0 = nf0; f1 = nf1; fNorm = nfNorm;
  }
  if (!(fNorm <= 1e-9 * size)) return null;
  if (seedLen > 1e-9 * d && dx * sdx + dy * sdy + dz * sdz <= 0) return null;
  const uv: XY = [u, v], p = pointOn(S, u, v), n = normalOn(S, u, v);
  return { p, uv, n };
}

/**
 * A chamfer station at (X, t): contacts pA on A at distance dA and pB on B at distance dB in the normal plane through X
 * square to t. Returns null when either surface solve fails to converge or flips branch.
 */
export function solveChamferStation(A: Sheet, B: Sheet, dA: number, dB: number, X: Point, t: Point, seedA: XY, seedB: XY, size: number): Station | null {
  const cA = solveChamferContact(A, dA, X, t, seedA, size);
  if (!cA) return null;
  const cB = solveChamferContact(B, dB, X, t, seedB, size);
  if (!cB) return null;
  const mid = midpoint3(cA.p, cB.p);
  return { X, t, c: mid, pA: cA.p, pB: cB.p, uvA: cA.uv, uvB: cB.uv, nA: cA.n, nB: cB.n };
}

/** A station's section: its five corners (T1, T1 grown, the grown corner, T2 grown, T2) and the arc's middle pole and weight. */
export interface Section { readonly corners: Point[]; readonly mid: Point; readonly w: number; readonly c: Point; /** Contact face normals at T1 (corner 0) and T2 (corner 4), kept for exact analytic torus axis alignment. */ readonly nA?: Point; readonly nB?: Point; /** The fillet's inner poles, from T2 (corner 4) to T1 (corner 0), weights 1, when it is not a conic of `mid` and `w` (a G2 section, R10.5b). */ readonly poles?: readonly Point[]; /** True for a straight ruled bevel (chamfer) from T2 (corner 4) to T1 (corner 0). */ readonly linear?: boolean }
/**
 * The fillet's section shape (R10.5b, D103): the ball's arc (circular, the default); a conic between the same contacts,
 * tangent there to the faces, its shape ρ ∈ (0, 1) (weight ρ/(1 − ρ) at the faces' corner; 0.5 a parabola; a circle at
 * the arc's own ρ); or G2 — a quartic tangent to both faces with their normal curvature across the contact, its inner
 * poles a fraction `tension` of the way to the faces' corner.
 */
export type SectionShape = { readonly kind: 'circular' } | { readonly kind: 'conic'; readonly rho: number } | { readonly kind: 'g2'; readonly tension: number };
/** A station's shape terms: for G2, the faces' normal curvatures across the contacts (along the section, at T1 and T2). */
export type ShapeAt = { readonly kind: 'conic'; readonly w: number } | { readonly kind: 'g2'; readonly tension: number; readonly kA: number; readonly kB: number };
/**
 * The section of a station, grown g outside the corner (σ as for the ball: along −σ n at each contact, or along `growA`,
 * `growB` where given — beside a corner the ball rolls round, into the wedge there, R10.3a); null when it is degenerate.
 */
export function sectionOf(st: Station, sA: number, sB: number, r: number, g: number, growA?: Point, growB?: Point, shape?: ShapeAt): Section | null {
  const T1 = st.pA, T2 = st.pB, c = st.c, a = sub(T1, c), b = sub(T2, c), m = cross(a, b);
  if (!(len(m) > 1e-12 * r * r)) return null;
  const mz = unit(m), T1o = growA ? addScaled(T1, growA, g) : subScaled(T1, st.nA, sA * g), T2o = growB ? addScaled(T2, growB, g) : subScaled(T2, st.nB, sB * g);
  // The faces' lines in the section, from the contacts towards the edge.
  let d1 = unitCross(mz, st.nA), d2 = unitCross(mz, st.nB);
  if (dot(d1, sub(T2, T1)) < 0) d1 = neg(d1);
  if (dot(d2, sub(T1, T2)) < 0) d2 = neg(d2);
  // Their corner: T1o + s d1 = T2o + s' d2 (least squares in the plane).
  const w0 = sub(T1o, T2o), A11 = lenSq(d1), A12 = -dot(d1, d2), A22 = lenSq(d2), b1 = -dot(d1, w0), b2 = dot(d2, w0), det = A11 * A22 - A12 * A12;
  if (!(Math.abs(det) > 1e-9)) return null;
  const s1 = (b1 * A22 - A12 * b2) / det, O = addScaled(T1o, d1, s1);
  if (!(s1 > 0)) return null;
  const theta = Math.acos(clamp(dot(unit(a), unit(b)), -1, 1)), w = Math.cos(theta / 2);
  // (Q, the faces' corner in the section: where their tangents at the contacts meet — every shape's tangent there.)
  const mid = addScaled(c, unit(add(a, b)), r / w);
  if (shape?.kind === 'conic') return { corners: [T1, T1o, O, T2o, T2], mid, w: shape.w, c };
  if (shape?.kind === 'g2') {
    // (P1, P3 on the tangents; P2 so that the quartic's curvature across each contact is the face's: (P2 − T)·n = 4/3 κ |P1 − T|².
    // P2 = T1 + x d1 + y nA in the section's plane, which holds both normals.)
    const P1 = addScaled(T1, sub(mid, T1), shape.tension), P3 = addScaled(T2, sub(mid, T2), shape.tension);
    const nA = unit(a), nB = unit(b), e1 = sub(mid, T1), ex = unit(reject3(e1, nA));
    const y = 4 / 3 * shape.kA * dotSub(P1, T1, sub(P1, T1)), bB = 4 / 3 * shape.kB * dotSub(P3, T2, sub(P3, T2)), den = dot(nB, ex);
    if (!(Math.abs(den) > 1e-9)) return null;
    const x = (dot(nB, sub(T2, T1)) + bB - y * dot(nA, nB)) / den, P2 = add(T1, addScaled(scale(ex, x), nA, y));
    return { corners: [T1, T1o, O, T2o, T2], mid, w, c, poles: [P3, P2, P1] };
  }
  return { corners: [T1, T1o, O, T2o, T2], mid, w, c, nA: st.nA, nB: st.nB };
}
/**
 * The planar bevel section of a chamfer station, strictly coplanar in the normal plane through X square to st.t:
 * five corners [T1, T1o, O, T2o, T2] grown g outside the corner along the projected face normals, with a degree-1
 * ruled bevel from T2 to T1 and `c` placed g outside the bevel face along its outward normal (for `facesOut` & caps).
 */
export function chamferSectionOf(st: Station, sA: number, sB: number, g: number, growA?: Point, growB?: Point): Section | null {
  const T1 = st.pA, T2 = st.pB, mz = unit(st.t), chord = sub(T1, T2), chordLen = len(chord);
  if (!(chordLen > 1e-9 * g)) return null;
  const nAProj = subScaled(st.nA, mz, dot(st.nA, mz)), nBProj = subScaled(st.nB, mz, dot(st.nB, mz));
  if (!(len(nAProj) > 1e-6 && len(nBProj) > 1e-6)) return null;
  const nAp = unit(nAProj), nBp = unit(nBProj);
  const gA = growA ? unit(reject3(growA, mz)) : scale(nAp, -sA);
  const gB = growB ? unit(reject3(growB, mz)) : scale(nBp, -sB);
  const T1o = addScaled(T1, gA, g), T2o = addScaled(T2, gB, g);
  let d1 = unitCross(mz, nAp), d2 = unitCross(mz, nBp);
  if (dot(d1, sub(T2, T1)) < 0) d1 = neg(d1);
  if (dot(d2, sub(T1, T2)) < 0) d2 = neg(d2);
  const w0 = sub(T1o, T2o), A11 = lenSq(d1), A12 = -dot(d1, d2), A22 = lenSq(d2), b1 = -dot(d1, w0), b2 = dot(d2, w0), det = A11 * A22 - A12 * A12;
  if (!(Math.abs(det) > 1e-9)) return null;
  const s1 = (b1 * A22 - A12 * b2) / det, s2 = (A11 * b2 - b1 * A12) / det;
  if (!(s1 > 0 && s2 > 0)) return null;
  const O = addScaled(T1o, d1, s1);
  const mid = midpoint3(T1, T2);
  let nBevel = unitCross(mz, unit(chord));
  if (dot(nBevel, sub(O, mid)) > 0) nBevel = neg(nBevel);
  if (!(dotSub(O, mid, nBevel) < -1e-9 * g && dotSub(T1o, T1, nBevel) < -1e-9 * g && dotSub(T2o, T2, nBevel) < -1e-9 * g)) return null;
  const c = addScaled(mid, nBevel, g);
  return { corners: [T1, T1o, O, T2o, T2], mid, w: 1, c, linear: true };
}
/** A station's shape terms: a conic's weight, or G2's normal curvatures of the faces across its contacts. */
export function shapeAt(shape: Exclude<SectionShape, { kind: 'circular' }>, st: Station, A: Sheet | null, B: Sheet | null, r: number): ShapeAt {
  if (shape.kind === 'conic') return { kind: 'conic', w: shape.rho / (1 - shape.rho) };
  const a = sub(st.pA, st.c), b = sub(st.pB, st.c), w = Math.cos(Math.acos(clamp(dot(unit(a), unit(b)), -1, 1)) / 2), Q = addScaled(st.c, unit(add(a, b)), r / w);
  const across = (T: Point, n: Point) => { const e = sub(Q, T); return unit(reject3(e, n)); };
  return {
    kind: 'g2',
    tension: shape.tension,
    kA: A ? normalCurvature(A, st.uvA, unit(a), across(st.pA, unit(a))) : 0,
    kB: B ? normalCurvature(B, st.uvB, unit(b), across(st.pB, unit(b))) : 0,
  };
}
/**
 * Detects swallowtail fold-back on the outer apex spine `corners[2]` (which occurs when strongly curved faces meet at
 * an acute dihedral angle so the offset tangent-plane intersection shoots past the chain's center of curvature, #5053).
 * When a fold-back is present, replaces `corners[2]` with the chain-anchored outward apex `st.X + 2*g*unit(st.X - st.c)`
 * (projected onto the section plane at open-chain end caps to preserve cap coplanarity).
 */
export function unfoldSectionApexes(sections: readonly Section[], sols: readonly Station[], g: number, closed: boolean): Section[] {
  const M = sections.length;
  if (M < 2 || sols.length !== M) return sections.slice();
  const limit = closed ? M : M - 1;
  let folded = false;
  for (let i = 0; i < limit; i++) {
    const j = (i + 1) % M;
    const s0 = sections[i], s1 = sections[j];
    const m0 = midpoint3(s0.corners[1], s0.corners[3]);
    const m1 = midpoint3(s1.corners[1], s1.corners[3]);
    const dm = sub(m1, m0);
    if (lenSq(dm) <= 1e-18) continue;
    const dO = sub(s1.corners[2], s0.corners[2]);
    if (dot(dO, dm) <= 0) { folded = true; break; }
  }
  if (!folded) return sections.slice();
  return sections.map((sec, i) => {
    const st = sols[i];
    const xc = sub(st.X, sec.c), xcLen = len(xc);
    if (!(xcLen > 1e-9)) return sec;
    let O = addScaled(st.X, xc, (2 * g) / xcLen);
    if (!closed && (i === 0 || i === M - 1)) {
      const m = triCross(sec.c, sec.corners[0], sec.corners[4]);
      const mLen = len(m);
      if (mLen > 1e-12) {
        const mz = div3(m, mLen);
        O = subScaled(O, mz, dotSub(O, sec.c, mz));
      }
    }
    return { ...sec, corners: [sec.corners[0], sec.corners[1], O, sec.corners[3], sec.corners[4]] };
  });
}

/** The fillet's section curve at t (0 at T2, 1 at T1): the quartic of its poles, linear bevel, or the conic of mid and w. */
export function sectionAt(s: Section, t: number): Point {
  if (s.linear) return addScaled(scale(s.corners[4], 1 - t), s.corners[0], t);
  if (s.poles) { let pts: Point[] = [s.corners[4], ...s.poles, s.corners[0]]; while (pts.length > 1) { const prev = pts; pts = prev.slice(1).map((q, i) => addScaled(scale(prev[i], 1 - t), q, t)); } return pts[0]; }
  const b0 = (1 - t) * (1 - t), b1 = 2 * t * (1 - t) * s.w, b2 = t * t, d = b0 + b1 + b2;
  return scale(addScaled(addScaled(scale(s.corners[4], b0), s.mid, b1), s.corners[0], b2), 1 / d);
}
/**
 * The normal curvature of a sheet at (u, v) along the unit tangent d, against the unit normal n (positive where it
 * curves towards n): its second derivative along d by central differences.
 */
export function normalCurvature(S: Sheet, uv: XY, n: Point, d: Point): number {
  const hu = 1e-5 * (S.u1 - S.u0), hv = 1e-5 * (S.v1 - S.v0), p = pointOn(S, uv[0], uv[1]);
  const Su = scale(sub(pointOn(S, uv[0] + hu, uv[1]), pointOn(S, uv[0] - hu, uv[1])), 1 / (2 * hu)), Sv = scale(sub(pointOn(S, uv[0], uv[1] + hv), pointOn(S, uv[0], uv[1] - hv)), 1 / (2 * hv));
  // (d = α Su + β Sv, least squares; then the curve (u, v) + s (α, β) has unit speed at s = 0.)
  const E = lenSq(Su), F = dot(Su, Sv), G = lenSq(Sv), du = dot(d, Su), dv = dot(d, Sv), det = E * G - F * F;
  if (!(Math.abs(det) > 1e-300)) return 0;
  // (Unit speed: s is arc length in mm; ±2e-3 mm, far above the rounding of the points' second difference.)
  const al = (G * du - F * dv) / det, be = (E * dv - F * du) / det, k = 2e-3, q = (s: number) => pointOn(S, uv[0] + al * s, uv[1] + be * s);
  return dot(scale(add(subScaled(q(k), p, 2), q(-k)), 1 / (k * k)), n);
}
