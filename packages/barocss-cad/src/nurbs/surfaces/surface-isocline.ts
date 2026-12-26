// D149: the isocline n·d = 0 of a NURBS surface for a pull direction d — where the surface turns from facing along the pull
// to facing against it (a mould's parting line across a straddling face). Traced on the exact unit normal (du × dv from the
// surface's first derivatives): marching squares over a slightly irregular grid of its domain (no grid line on a
// symmetric surface's isocline), each grid edge's crossing bisected 60 times, the crossings chained, then points added
// where the Catmull–Rom curve through them in the domain leaves the isocline by more than the tolerance (each new point
// Newton-corrected onto n·d = 0). n·d ≥ 0 counts as the + side, so an isocline along the domain's edge is not traced twice.
// Where du × dv vanishes (a pole) the normal is taken just inside the domain.
import { surfaceDomain, surfaceEvaluator, validateSurface } from '../../core/math.js';
import { surfaceD1Near } from './surface-closest.js';
import type { Point, Surface } from '../../types.js';
import { cross, dot, len, dist, dist2, div3, lerp2, clamp, expandAabb3 } from '../../core/vec3.js';

import { appendToMapArray } from '../../core/kernel-ssot-utils.js';

/** One isocline in the surface's domain: points on n·d = 0 in order, `closed` when it returns to its start. */
export interface SurfaceIsocline { readonly closed: boolean; readonly uv: readonly (readonly [number, number])[] }
export interface SurfaceIsoclineOptions {
  /** Grid cells along each domain side (default 32, 4 … 256). */
  readonly grid?: number;
  /** The largest distance (mm) of the Catmull–Rom curve through the points from the isocline (default 1e-7). */
  readonly tolerance?: number;
  /** At most this many points in all (default 20 000). */
  readonly maxPoints?: number;
}

type UV = [number, number];
interface Field { readonly S: Surface; readonly d: Point; readonly U: [number, number]; readonly V: [number, number]; readonly at: (u: number, v: number) => Point; readonly eval?: (u: number, v: number) => number }

/**
 * n·d with n the unit normal at (u, v). At a pole (du × dv vanishing: one derivative zero along a collapsed side), just
 * inside the domain across that side only, so the isocline's end there keeps its free coordinate.
 */
function fieldAt(F: Field, u: number, v: number): number {
  if (F.eval) return F.eval(u, v);
  let r = surfaceD1Near(F.S, u, v, F.U, F.V), n = cross(r.du, r.dv), l = len(n);
  if (!(l > 1e-12 * (dot(r.du, r.du) + dot(r.dv, r.dv)))) {
    const acrossV = dot(r.du, r.du) < dot(r.dv, r.dv), h = 1e-6 * (acrossV ? F.V[1] - F.V[0] : F.U[1] - F.U[0]), [lo, hi] = acrossV ? F.V : F.U, x = acrossV ? v : u;
    const y = x + h <= hi ? x + h : x - h;
    r = acrossV ? surfaceD1Near(F.S, u, y, F.U, F.V) : surfaceD1Near(F.S, y, v, F.U, F.V); n = cross(r.du, r.dv); l = len(n);
    if (!(l > 0) || y < lo) return 0;
  }
  return dot(n, F.d) / l;
}
const sideOf = (g: number) => g >= -1e-13;
/** The grid's coordinates: k/N moved by 0.0123·sin(2πk/N) of a side (monotone; the ends at the domain's ends). */
function gridLine(lo: number, hi: number, N: number): number[] {
  return Array.from({ length: N + 1 }, (_, k) => k === 0 ? lo : k === N ? hi : lo + (hi - lo) * (k / N + 0.0123 * Math.sin(2 * Math.PI * k / N)));
}
/** The crossing of n·d = 0 between a and b (their sides differ), bisected 60 times. */
function bisect(F: Field, a: UV, b: UV, sa: boolean): UV {
  let lo = 0, hi = 1;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (sideOf(fieldAt(F, a[0] + (b[0] - a[0]) * m, a[1] + (b[1] - a[1]) * m)) === sa) lo = m; else hi = m; }
  const m = (lo + hi) / 2;
  return lerp2(a, b, m);
}
/** q moved onto n·d = 0 by Newton steps along the field's gradient in the domain (clamped to it). */
function onIsocline(F: Field, q: UV): UV {
  let u = q[0], v = q[1];
  const hu = 1e-7 * (F.U[1] - F.U[0]), hv = 1e-7 * (F.V[1] - F.V[0]);
  for (let it = 0; it < 12; it++) {
    const g = fieldAt(F, u, v); if (g === 0) break;
    const ua = u + hu <= F.U[1] ? u + hu : u - hu, va = v + hv <= F.V[1] ? v + hv : v - hv;
    const gu = (fieldAt(F, ua, v) - g) / (ua - u), gv = (fieldAt(F, u, va) - g) / (va - v), g2 = gu * gu + gv * gv;
    if (!(g2 > 0)) break;
    const du = -g * gu / g2, dv = -g * gv / g2;
    u = clamp(u + du, F.U[0], F.U[1]); v = clamp(v + dv, F.V[0], F.V[1]);
    if (Math.abs(du) <= 1e-15 * (F.U[1] - F.U[0]) && Math.abs(dv) <= 1e-15 * (F.V[1] - F.V[0])) break;
  }
  return [u, v];
}
/** Centripetal Catmull–Rom (α = 0.5) point between p1 and p2 at s ∈ [0, 1] (guaranteed cusp- and loop-free, #4367). */
export function catmullRom(p0: readonly number[], p1: readonly number[], p2: readonly number[], p3: readonly number[], s: number): UV {
  const d01 = Math.sqrt(dist2(p1, p0));
  const d12 = Math.sqrt(dist2(p2, p1));
  const d23 = Math.sqrt(dist2(p3, p2));
  if (!(d12 > 1e-15)) return [p1[0], p1[1]];
  const t0 = 0;
  const t1 = d01 > 1e-15 ? d01 : d12;
  const t2 = t1 + d12;
  const t3 = t2 + (d23 > 1e-15 ? d23 : d12);
  const t = t1 + s * d12;
  const lerp = (a: readonly number[], b: readonly number[], ta: number, tb: number): UV => lerp2(a, b, (t - ta) / (tb - ta));
  const A1 = lerp(p0, p1, t0, t1), A2 = lerp(p1, p2, t1, t2), A3 = lerp(p2, p3, t2, t3);
  return lerp(lerp(A1, A2, t0, t2), lerp(A2, A3, t1, t3), t1, t2);
}
/** The neighbours of interval i of a point chain (an open one's ends mirrored). */
export function chainNeighbours(P: readonly (readonly number[])[], i: number, closed: boolean): [readonly number[], readonly number[], readonly number[], readonly number[]] {
  const n = P.length, p1 = P[i], p2 = P[(i + 1) % n];
  const p0 = i > 0 ? P[i - 1] : closed ? P[n - 1] : [2 * p1[0] - p2[0], 2 * p1[1] - p2[1]];
  const p3 = i + 2 < n ? P[i + 2] : closed ? P[(i + 2) % n] : [2 * p2[0] - p1[0], 2 * p2[1] - p1[1]];
  return [p0, p1, p2, p3];
}

/** The isoclines n·d = 0 of `surface` for the pull `pull` (any length), in its domain. */
export function surfaceIsoclines(surface: Surface, pull: readonly number[], options: SurfaceIsoclineOptions = {}): SurfaceIsocline[] {
  validateSurface(surface);
  const l = len(pull);
  if (!(l > 0) || !Number.isFinite(l)) throw new RangeError('surfaceIsoclines: the pull must be a finite, nonzero vector');
  return traceFieldZero(surface, div3(pull, l), undefined, options);
}

/** Trace zero contours `evalFn(u, v) = 0` on `surface`'s domain with exact bisection and adaptive refinement. */
export function traceSurfaceScalarZero(
  surface: Surface,
  evalFn: (u: number, v: number) => number,
  options: SurfaceIsoclineOptions = {},
): SurfaceIsocline[] {
  return traceFieldZero(surface, [0, 0, 1], evalFn, options);
}

function traceFieldZero(
  surface: Surface,
  d: Point,
  evalFn: ((u: number, v: number) => number) | undefined,
  options: SurfaceIsoclineOptions,
): SurfaceIsocline[] {
  const N = options.grid ?? 32, rawTol = options.tolerance ?? 1e-7, maxPoints = options.maxPoints ?? 20000;
  if (!Number.isInteger(N) || N < 4 || N > 256) throw new RangeError('surfaceIsoclines: grid must be a whole number from 4 to 256');
  if (!Number.isFinite(rawTol) || !(rawTol > 0)) throw new RangeError('surfaceIsoclines: tolerance must be above 0');
  if (!Number.isInteger(maxPoints) || maxPoints < 2) throw new RangeError('surfaceIsoclines: maxPoints must be a whole number of at least 2');
  const D = surfaceDomain(surface), F: Field = { S: surface, d, U: D.u, V: D.v, at: surfaceEvaluator(surface), ...(evalFn ? { eval: evalFn } : {}) };
  const us = gridLine(D.u[0], D.u[1], N), vs = gridLine(D.v[0], D.v[1], N);
  const lo3: Point = [Infinity, Infinity, Infinity], hi3: Point = [-Infinity, -Infinity, -Infinity];
  for (let a = 0; a <= 4; a++) for (let b = 0; b <= 4; b++) expandAabb3(lo3, hi3, F.at(us[(a * N) >> 2], vs[(b * N) >> 2]));
  const size = dist(hi3, lo3), tol = options.tolerance === undefined ? Math.max(rawTol, 1e-8 * size) : rawTol, PHI = 0.618033988749895, Z = 1e-9;
  const inspect = (fixed: 0 | 1, at: number, inner: number) => {
    const ts = fixed ? us : vs, pt = (t: number): UV => fixed ? [t, at] : [at, t], o = F.at(...pt(ts[0]));
    const mids = Array.from({ length: N }, (_, k) => ts[k] + PHI * (ts[k + 1] - ts[k]));
    if (!evalFn && [...ts, ...mids].every(t => dist(F.at(...pt(t)), o) <= 1e-11 * (size + 1))) {
      return { pole: true, cz: new Array<boolean>(N).fill(false), runs: [] as UV[][] };
    }
    const gn = ts.map(t => Math.abs(fieldAt(F, ...pt(t))) <= Z);
    const cz = mids.map((m, k) => gn[k] && gn[k + 1] && Math.abs(fieldAt(F, ...pt(m))) <= Z), runs: UV[][] = [];
    const bi = (l0: number, h0: number, zLo: boolean) => {
      let lo = l0, hi = h0;
      for (let it = 0; it < 50; it++) { const m = (lo + hi) / 2; if ((Math.abs(fieldAt(F, ...pt(m))) <= Z) === zLo) lo = m; else hi = m; }
      return pt((lo + hi) / 2);
    };
    for (let a = 0; a < N; a++) if (cz[a]) {
      let b = a; while (b + 1 < N && cz[b + 1]) b++;
      if ([...ts.slice(a, b + 2), ...mids.slice(a, b + 1)].some(t => Math.abs(fixed ? fieldAt(F, t, inner) : fieldAt(F, inner, t)) > 1e-8)) {
        const r = ts.slice(a, b + 2).map(pt);
        if (a > 0) r.unshift(bi(ts[a - 1], ts[a], false));
        if (b + 1 < N) r.push(bi(ts[b + 1], ts[b + 2], true));
        runs.push(r);
      }
      a = b;
    }
    return { pole: false, cz, runs };
  };
  const bV0 = inspect(1, D.v[0], vs[1]), bV1 = inspect(1, D.v[1], vs[N - 1]);
  const bU0 = inspect(0, D.u[0], us[1]), bU1 = inspect(0, D.u[1], us[N - 1]);
  const nodeDeg = (b: ReturnType<typeof inspect>, k: number) => b.pole || (k < N && b.cz[k]) || (k > 0 && b.cz[k - 1]);
  const edgeDeg = (b: ReturnType<typeof inspect>, k: number) => b.pole || b.cz[k];
  const coordDeg = (b: ReturnType<typeof inspect>, ts: readonly number[], t: number) =>
    b.pole || b.cz.some((z, k) => z && t >= ts[k] - 1e-12 && t <= ts[k + 1] + 1e-12);
  const side: boolean[] = [];
  for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) {
    const ii = i === 0 && nodeDeg(bU0, j) ? 1 : i === N && nodeDeg(bU1, j) ? N - 1 : i;
    const jj = j === 0 && nodeDeg(bV0, i) ? 1 : j === N && nodeDeg(bV1, i) ? N - 1 : j;
    side.push(sideOf(fieldAt(F, us[ii], vs[jj])));
  }
  const s = (i: number, j: number) => side[i * (N + 1) + j];
  const crossing = new Map<number, UV>();
  const crossAt = (id: number): UV => {
    let q = crossing.get(id); if (q) return q;
    const k = id >> 1, i = Math.floor(k / (N + 1)), j = k % (N + 1), vertical = (id & 1) === 1;
    const ii = vertical ? (i === 0 && edgeDeg(bU0, j) ? 1 : i === N && edgeDeg(bU1, j) ? N - 1 : i) : i;
    const jj = vertical ? j : (j === 0 && edgeDeg(bV0, i) ? 1 : j === N && edgeDeg(bV1, i) ? N - 1 : j);
    const a: UV = [us[ii], vs[jj]], b: UV = vertical ? [us[ii], vs[jj + 1]] : [us[ii + 1], vs[jj]];
    q = bisect(F, a, b, s(i, j));
    if (ii !== i) q = [us[i], q[1]]; else if (jj !== j) q = [q[0], vs[j]];
    crossing.set(id, q); return q;
  };
  const links = new Map<number, number[]>(), link = (a: number, b: number) => { for (const [x, y] of [[a, b], [b, a]]) appendToMapArray(links, x, y); };
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const c = [s(i, j), s(i + 1, j), s(i + 1, j + 1), s(i, j + 1)];
    const ids = [2 * (i * (N + 1) + j), 2 * ((i + 1) * (N + 1) + j) + 1, 2 * (i * (N + 1) + j + 1), 2 * (i * (N + 1) + j) + 1];
    const hit = [0, 1, 2, 3].filter(e => c[e] !== c[(e + 1) % 4]);
    if (hit.length === 2) link(ids[hit[0]], ids[hit[1]]);
    else if (hit.length === 4) {
      const centre = sideOf(fieldAt(F, (us[i] + us[i + 1]) / 2, (vs[j] + vs[j + 1]) / 2));
      if (centre === c[0]) { link(ids[0], ids[1]); link(ids[2], ids[3]); } else { link(ids[3], ids[0]); link(ids[1], ids[2]); }
    }
  }
  const used = new Set<number>(), chains: { closed: boolean; ids: number[] }[] = [];
  const walk = (start: number): number[] => {
    const out = [start]; used.add(start);
    for (let cur = start; ;) { const next = (links.get(cur) ?? []).find(x => !used.has(x)); if (next === undefined) break; used.add(next); out.push(next); cur = next; }
    return out;
  };
  for (const [id, l2] of links) if (l2.length === 1 && !used.has(id)) chains.push({ closed: false, ids: walk(id) });
  for (const id of links.keys()) if (!used.has(id)) chains.push({ closed: true, ids: walk(id) });
  const comps: { closed: boolean; P: UV[]; refine: boolean }[] = [];
  const domSpan = Math.max(F.U[1] - F.U[0], F.V[1] - F.V[0], 1e-9), minInitGap = 1e-7 * domSpan;
  for (const ch of chains) {
    let P: UV[] = ch.ids.map(crossAt);
    if (P.length < 2) continue;
    if (!ch.closed && P.length >= 3) for (const [e, n1, n2] of [[0, 1, 2], [P.length - 1, P.length - 2, P.length - 3]]) {
      const q = P[e], a = P[n1], b = P[n2];
      const onV = (q[1] === D.v[0] && coordDeg(bV0, us, q[0])) || (q[1] === D.v[1] && coordDeg(bV1, us, q[0]));
      const onU = (q[0] === D.u[0] && coordDeg(bU0, vs, q[1])) || (q[0] === D.u[1] && coordDeg(bU1, vs, q[1]));
      if (onV && a[1] !== b[1]) P[e] = [clamp(a[0] + (a[0] - b[0]) * (q[1] - a[1]) / (a[1] - b[1]), D.u[0], D.u[1]), q[1]];
      else if (onU && a[0] !== b[0]) P[e] = [q[0], clamp(a[1] + (a[1] - b[1]) * (q[0] - a[0]) / (a[0] - b[0]), D.v[0], D.v[1])];
    }
    if (P.length > 2) {
      const dedup: UV[] = [P[0]];
      for (let i = 1; i < P.length - 1; i++) {
        const prev = dedup[dedup.length - 1];
        if (Math.hypot(P[i][0] - prev[0], P[i][1] - prev[1]) >= minInitGap) dedup.push(P[i]);
      }
      const last = P[P.length - 1];
      if (!ch.closed || Math.hypot(last[0] - P[0][0], last[1] - P[0][1]) >= minInitGap) {
        if (dedup.length > 1 && Math.hypot(last[0] - dedup[dedup.length - 1][0], last[1] - dedup[dedup.length - 1][1]) < minInitGap) dedup[dedup.length - 1] = last;
        else dedup.push(last);
      }
      P = dedup;
    }
    if (P.length >= (ch.closed ? 3 : 2)) comps.push({ closed: ch.closed, P, refine: true });
  }
  for (const b of [bV0, bV1, bU0, bU1]) for (const run of b.runs) if (run.length >= 2) comps.push({ closed: false, P: run, refine: false });
  let total = 0, remMin = comps.reduce((acc, c) => acc + (c.closed ? 3 : 2), 0);
  const out: SurfaceIsocline[] = [];
  for (let ci = 0; ci < comps.length; ci++) {
    const comp = comps[ci], minLen = comp.closed ? 3 : 2, avail = maxPoints - total;
    remMin -= minLen;
    if (avail < minLen) continue;
    const cap = avail >= minLen + remMin ? Math.max(minLen, Math.min(avail - remMin, Math.floor(avail / (comps.length - ci)))) : minLen;
    let P = comp.P;
    if (comp.refine) for (let pass = 0; pass < 12; pass++) {
      const next: UV[] = [], intervals = comp.closed ? P.length : P.length - 1;
      let added = 0;
      for (let i = 0; i < P.length; i++) {
        next.push(P[i]);
        if (i >= intervals || P.length + added >= cap) continue;
        const a = P[i], b = P[(i + 1) % P.length]; if (dist(F.at(a[0], a[1]), F.at(b[0], b[1])) <= 4 * tol) continue;
        const [p0, p1, p2, p3] = chainNeighbours(P, i, comp.closed), c = catmullRom(p0, p1, p2, p3, 0.5);
        const m: UV = [clamp(c[0], F.U[0], F.U[1]), clamp(c[1], F.V[0], F.V[1])];
        const abx = b[0] - a[0], aby = b[1] - a[1], ab2 = abx * abx + aby * aby;
        const projOnChord = (pt: UV) => (ab2 > 1e-24 ? ((pt[0] - a[0]) * abx + (pt[1] - a[1]) * aby) / ab2 : 0.5);
        const q = onIsocline(F, m), offCurve = dist(F.at(m[0], m[1]), F.at(q[0], q[1])) > tol, tq = projOnChord(q);
        if (!(tq > 0.05 && tq < 0.95)) {
          const midUv: UV = [0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1])], qMid = onIsocline(F, midUv), tMid = projOnChord(qMid);
          if (tMid > 0.05 && tMid < 0.95 && (offCurve || dist(F.at(midUv[0], midUv[1]), F.at(qMid[0], qMid[1])) > tol)) { next.push(qMid); added++; }
        } else if (offCurve) { next.push(q); added++; }
      }
      P = next;
      if (!added) break;
    }
    const pts = P.length <= cap ? P : comp.closed
      ? Array.from({ length: cap }, (_, k) => P[Math.floor((k * P.length) / cap)])
      : Array.from({ length: cap }, (_, k) => P[Math.round((k * (P.length - 1)) / (cap - 1))]);
    total += pts.length;
    out.push({ closed: comp.closed, uv: pts });
  }
  return out;
}
