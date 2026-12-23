// K4 (D143): the point of a NURBS surface nearest a given point — Gauss–Newton on the surface's exact first derivatives,
// from a seed (given, or the nearest node of a parameter grid), each step clamped to the domain. It replaces the studio's
// three projections (the draft field's, IM2; the trim loops', and the display mesh's chord measure, both on central
// differences). Gauss–Newton drops the second-derivative term of the distance's Hessian: it converges quadratically on
// the surface (a display mesh's vertex, a curve lying on it) and linearly off it, at a rate of about the distance times
// the curvature; a step that would take the surface farther is halved (beyond the radius of curvature the whole step
// overshoots). Exactly on a C0 knot (a circle's quadrant joins, G1 in space) the derivatives are taken just off it.
import { evaluateSurface, surfaceDomain } from '../../core/math.js';
import { surfaceD1Evaluator, type SurfaceD1Result } from '../../core/derivatives.js';
import { surfaceD2Evaluator, type SurfaceD2Result } from '../../core/second-derivatives.js';
import type { Point, Surface } from '../../types.js';

/** A surface's points on an (n + 1) × (n + 1) grid of its domain, for seeds: build once per surface, pass to every query. */
export interface SurfaceSeedGrid {
  readonly n: number; readonly u: readonly [number, number]; readonly v: readonly [number, number]; readonly points: Float64Array;
  /** The surface it was built for, and its derivatives validated once (K8, D185): a query on that surface uses them. */
  readonly surface?: Surface; readonly evaluators?: SurfaceEvaluators;
}
const DEFAULT_GRID_N = 24;
const CLOSEST_CACHE_BITS = 10;
const CLOSEST_CACHE_SIZE = 1 << CLOSEST_CACHE_BITS;
const CLOSEST_CACHE_MASK = CLOSEST_CACHE_SIZE - 1;
const _hashBuf = new ArrayBuffer(24);
const _hashF64 = new Float64Array(_hashBuf);
const _hashU32 = new Uint32Array(_hashBuf);

function mixFloat64(h: number, v: number): number {
  _hashF64[0] = v === 0 ? 0 : v;
  h = Math.imul(h ^ _hashU32[0], 0x9e3779b1);
  return Math.imul(h ^ _hashU32[1], 0x85ebca6b) | 0;
}

/** Fast allocation-free content fingerprint to detect in-place control-point, weight, or knot mutations (#5200). */
function surfaceFingerprint(surface: Surface): number {
  const cp = surface.controlPoints;
  const wt = surface.weights;
  const ku = surface.knotsU;
  const kv = surface.knotsV;
  let h = 0x811c9dc5 | 0;
  h = Math.imul(h ^ surface.degreeU, 0x01000193);
  h = Math.imul(h ^ surface.degreeV, 0x01000193);
  h = Math.imul(h ^ ku.length, 0x01000193);
  h = Math.imul(h ^ kv.length, 0x01000193);
  for (let i = 0; i < ku.length; i++) h = mixFloat64(h, ku[i]);
  for (let i = 0; i < kv.length; i++) h = mixFloat64(h, kv[i]);
  for (let i = 0; i < cp.length; i++) {
    const row = cp[i];
    const wRow = wt[i];
    h = Math.imul(h ^ row.length, 0x01000193);
    for (let j = 0; j < row.length; j++) {
      const pt = row[j];
      h = mixFloat64(h, pt[0]);
      h = mixFloat64(h, pt[1]);
      h = mixFloat64(h, pt[2]);
      h = mixFloat64(h, wRow[j]);
    }
  }
  return h | 0;
}

function hashPoint3Slot(x: number, y: number, z: number): number {
  _hashF64[0] = x === 0 ? 0 : x;
  _hashF64[1] = y === 0 ? 0 : y;
  _hashF64[2] = z === 0 ? 0 : z;
  let h = _hashU32[0] ^ Math.imul(_hashU32[1], 0x85ebca6b);
  h = Math.imul(h ^ _hashU32[2], 0x9e3779b1) ^ Math.imul(_hashU32[3], 0xc2b2ae35);
  h = Math.imul(h ^ _hashU32[4], 0x27d4eb2f) ^ _hashU32[5];
  return (Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> (32 - CLOSEST_CACHE_BITS)) & CLOSEST_CACHE_MASK;
}

interface SurfaceClosestCache {
  fingerprint: number;
  readonly qx: Float64Array;
  readonly qy: Float64Array;
  readonly qz: Float64Array;
  readonly results: (SurfaceClosestPoint | undefined)[];
}

interface DefaultGridCacheEntry {
  fingerprint: number;
  grid: SurfaceSeedGrid;
}

const defaultGridCache = new WeakMap<Surface, DefaultGridCacheEntry>();
const surfaceClosestCache = new WeakMap<Surface, SurfaceClosestCache>();

function defaultSeedGridOf(surface: Surface, fingerprint: number): SurfaceSeedGrid {
  const entry = defaultGridCache.get(surface);
  if (entry && entry.fingerprint === fingerprint) return entry.grid;
  const grid = surfaceSeedGrid(surface, DEFAULT_GRID_N);
  defaultGridCache.set(surface, { fingerprint, grid });
  return grid;
}

function closestCacheOf(surface: Surface, fingerprint: number): SurfaceClosestCache {
  let c = surfaceClosestCache.get(surface);
  if (!c) {
    c = {
      fingerprint,
      qx: new Float64Array(CLOSEST_CACHE_SIZE),
      qy: new Float64Array(CLOSEST_CACHE_SIZE),
      qz: new Float64Array(CLOSEST_CACHE_SIZE),
      results: new Array<SurfaceClosestPoint | undefined>(CLOSEST_CACHE_SIZE),
    };
    surfaceClosestCache.set(surface, c);
  } else if (c.fingerprint !== fingerprint) {
    c.fingerprint = fingerprint;
    c.results.fill(undefined);
  }
  return c;
}

/** A surface's first derivatives, validated once, and its second, admitted on first use. */
interface SurfaceEvaluators { readonly d1: (u: number, v: number) => SurfaceD1Result; d2: ((u: number, v: number) => SurfaceD2Result) | null | undefined }
const evaluatorsOf = (surface: Surface): SurfaceEvaluators => ({ d1: surfaceD1Evaluator(surface), d2: undefined });
export function surfaceSeedGrid(surface: Surface, n = 24): SurfaceSeedGrid {
  const D = surfaceDomain(surface), points = new Float64Array(3 * (n + 1) * (n + 1));
  for (let i = 0; i <= n; i++) {
    const u = i === 0 ? D.u[0] : (i === n ? D.u[1] : Math.min(D.u[1], Math.max(D.u[0], D.u[0] + (D.u[1] - D.u[0]) * i / n)));
    for (let j = 0; j <= n; j++) {
      const v = j === 0 ? D.v[0] : (j === n ? D.v[1] : Math.min(D.v[1], Math.max(D.v[0], D.v[0] + (D.v[1] - D.v[0]) * j / n)));
      const p = evaluateSurface(surface, u, v), k = 3 * (i * (n + 1) + j);
      points[k] = p[0]; points[k + 1] = p[1]; points[k + 2] = p[2];
    }
  }
  return { n, u: D.u, v: D.v, points, surface, evaluators: evaluatorsOf(surface) };
}

export interface SurfaceClosestPoint {
  readonly u: number; readonly v: number;
  /** The surface's point there, and its distance from the query point. */
  readonly point: Point; readonly distance: number;
  /** The unit normal du × dv there ([0, 0, 0] where the surface is degenerate, a pole). */
  readonly normal: Point;
  readonly iterations: number;
}
export interface SurfaceClosestOptions {
  /** Where to start; else the nearest node of `grid`. */
  readonly seed?: readonly [number, number];
  /** The seed grid (prebuilt, or its n; default 24) when no seed is given. */
  readonly grid?: SurfaceSeedGrid | number;
  /** At most this many steps (default 30). */
  readonly iterations?: number;
}

const NUDGE: readonly (readonly [number, number])[] = [[1e-11, 0], [-1e-11, 0], [0, 1e-11], [0, -1e-11], [1e-11, 1e-11], [-1e-11, -1e-11], [1e-11, -1e-11], [-1e-11, 1e-11]];
/** First derivatives at (u, v); exactly on a C0 knot, just off it inside the domain (the first nudge that evaluates). */
export function surfaceD1Near(surface: Surface, u: number, v: number, U: readonly [number, number], V: readonly [number, number]): SurfaceD1Result {
  return d1Near(surfaceD1Evaluator(surface), u, v, U, V);
}
function d1Near(d1: SurfaceEvaluators['d1'], u: number, v: number, U: readonly [number, number], V: readonly [number, number]): SurfaceD1Result {
  try { return d1(u, v); } catch { /* on a C0 knot */ }
  for (const [eu, ev] of NUDGE) {
    const uu = Math.min(U[1], Math.max(U[0], u + eu * (U[1] - U[0]))), vv = Math.min(V[1], Math.max(V[0], v + ev * (V[1] - V[0])));
    try { return d1(uu, vv); } catch { /* the next */ }
  }
  throw new RangeError(`closestPointOnSurface: no first derivative near (${u}, ${v})`);
}

/** Second derivatives at (u, v), or null where they are not defined (a knot of too little continuity, or a surface not admitted). */
function secondDerivatives(E: SurfaceEvaluators, surface: Surface, u: number, v: number): SurfaceD2Result | null {
  if (E.d2 === undefined) { try { E.d2 = surfaceD2Evaluator(surface); } catch { E.d2 = null; } }
  if (!E.d2) return null;
  try { return E.d2(u, v); } catch { return null; }
}
const dist2 = (q: Point, x: number, y: number, z: number) => (q[0] - x) ** 2 + (q[1] - y) ** 2 + (q[2] - z) ** 2;

const POLE_COLLAPSE_REL = 1e-10;
const POLE_AZIMUTH_CANDIDATES = 24;

function refineGaussNewton(
  surface: Surface,
  Ev: SurfaceEvaluators,
  U: readonly [number, number],
  V: readonly [number, number],
  u0: number,
  v0: number,
  x: number,
  y: number,
  z: number,
  steps: number,
): { u: number; v: number; e: SurfaceD1Result; f2: number; it: number } {
  const d1 = Ev.d1;
  const scale = 1 + x * x + y * y + z * z;
  const domSpan = (U[1] - U[0]) + (V[1] - V[0]);
  let u = u0, v = v0, it = 0, e = d1Near(d1, u, v, U, V), f2 = dist2(e.point, x, y, z), last = Infinity, lastRatio = 0, stalledSteps = 0;
  for (; it < steps; it++) {
    const rx = e.point[0] - x, ry = e.point[1] - y, rz = e.point[2] - z;
    const a = e.du[0] * e.du[0] + e.du[1] * e.du[1] + e.du[2] * e.du[2], b = e.du[0] * e.dv[0] + e.du[1] * e.dv[1] + e.du[2] * e.dv[2], c = e.dv[0] * e.dv[0] + e.dv[1] * e.dv[1] + e.dv[2] * e.dv[2];
    const gu = rx * e.du[0] + ry * e.du[1] + rz * e.du[2], gv = rx * e.dv[0] + ry * e.dv[1] + rz * e.dv[2], det = a * c - b * b;
    if (!(Math.abs(det) > 1e-300)) break;
    let du = -(c * gu - b * gv) / det, dv = -(a * gv - b * gu) / det;
    // (On a domain edge with the step pointing out of it, the foot lies on that edge: the other parameter alone is
    // solved for, Gauss–Newton along the edge's curve. The step solved in both and then clamped kept pointing out, and
    // its free part, coupled to the clamped one, crawled: a point off a face's patch, its foot on an edge, ran all 30
    // steps. K11, D211.)
    const outU = (u <= U[0] && du < 0) || (u >= U[1] && du > 0), outV = (v <= V[0] && dv < 0) || (v >= V[1] && dv > 0);
    if (outU && !outV) { du = 0; dv = -gv / c; } else if (outV && !outU) { dv = 0; du = -gu / a; }
    const edge = outU !== outV ? (outU ? 1 : 0) : -1;
    // The step taken whole when it brings the surface nearer (always, near the surface: Gauss–Newton's own iteration);
    // else halved until it does. Far from a convex surface — farther than its radius of curvature — the whole step
    // overshoots by about 1 + distance × curvature and would swing round the surface without converging.
    let t = 1, nu = u, nv = v, next = e, n2 = f2;
    for (let half = 0; half < 40; half++, t /= 2) {
      nu = Math.min(U[1], Math.max(U[0], u + t * du)); nv = Math.min(V[1], Math.max(V[0], v + t * dv));
      next = d1Near(d1, nu, nv, U, V); n2 = dist2(next.point, x, y, z);
      if (n2 <= f2 * (1 + 1e-12) + 1e-28 * scale) break;
    }
    // (The step as taken, clamped: at a domain edge the foot is on the edge and the raw step keeps pointing out.)
    let su = nu - u, sv = nv - v;
    const size = Math.abs(su) + Math.abs(sv);
    // Slow (two steps running shrinking by less than 3⅓: linear convergence — a point far off the surface, or near its centre of
    // curvature on the concave side, where Gauss–Newton's rate is about distance × curvature): Newton's step with the second derivatives
    // is tried too, where the full Hessian is positive definite, and kept when it ends nearer. (Second derivatives cost
    // some 30 first ones: only when needed.)
    const ratio = size / last;
    if (ratio > 0.3 && lastRatio > 0.3 && size > 1e-12 * (U[1] - U[0] + V[1] - V[0])) {
      const h = secondDerivatives(Ev, surface, u, v);
      // (Along an edge, Newton's step in its one parameter.)
      if (h && edge === 0) {
        const A = a + rx * h.duu[0] + ry * h.duu[1] + rz * h.duu[2];
        if (A > 0) { const wu = Math.min(U[1], Math.max(U[0], u - gu / A)), w = d1Near(d1, wu, v, U, V), w2 = dist2(w.point, x, y, z); if (w2 < n2) { su = wu - u; sv = 0; nu = wu; nv = v; next = w; n2 = w2; } }
      } else if (h && edge === 1) {
        const C = c + rx * h.dvv[0] + ry * h.dvv[1] + rz * h.dvv[2];
        if (C > 0) { const wv = Math.min(V[1], Math.max(V[0], v - gv / C)), w = d1Near(d1, u, wv, U, V), w2 = dist2(w.point, x, y, z); if (w2 < n2) { su = 0; sv = wv - v; nu = u; nv = wv; next = w; n2 = w2; } }
      } else if (h) {
        const A = a + rx * h.duu[0] + ry * h.duu[1] + rz * h.duu[2], B = b + rx * h.duv[0] + ry * h.duv[1] + rz * h.duv[2], C = c + rx * h.dvv[0] + ry * h.dvv[1] + rz * h.dvv[2], D = A * C - B * B;
        if (A > 0 && D > 0) {
          const wu = Math.min(U[1], Math.max(U[0], u - (C * gu - B * gv) / D)), wv = Math.min(V[1], Math.max(V[0], v - (A * gv - B * gu) / D)), w = d1Near(d1, wu, wv, U, V), w2 = dist2(w.point, x, y, z);
          if (w2 < n2) { su = wu - u; sv = wv - v; nu = wu; nv = wv; next = w; n2 = w2; }
        }
      }
    }
    // (At the rounding floor — a small step larger than the last, the distance not falling — it is done, at the point
    // before: there Gauss–Newton's step, where distance × curvature exceeds 1, grows from the rounding noise each time and
    // the step test never held. K11, D211.)
    if (ratio > 1 && n2 >= f2 && Math.abs(su) + Math.abs(sv) < 1e-8 * domSpan) { it++; break; }
    // Stalled-Newton short-step early exit (cadrs#685): stop once two consecutive short steps fail to improve distance.
    const stepMag = Math.abs(su) + Math.abs(sv);
    const stalled = stepMag <= 1e-12 * domSpan && (n2 >= f2 * (1 - 1e-12) || Math.abs(f2 - n2) <= 1e-24 * scale);
    stalledSteps = stalled ? stalledSteps + 1 : 0;
    last = size; lastRatio = ratio;
    u = nu; v = nv; e = next; f2 = n2;
    if (stalledSteps >= 2) { it++; break; }
    // (Done when the step is below rounding: 1e-15 of the parameters' own size.)
    if (stepMag < 1e-15 * (1 + Math.abs(u) + Math.abs(v))) { it++; break; }
  }
  return { u, v, e, f2, it };
}

/**
 * Unit surface normal at (u, v). At collapsed poles where |du| or |dv| vanishes to floating-point
 * cancellation noise, computes the limiting normal via L'Hôpital's rule (duv × dv or du × duv)
 * with an inward-step fallback (#5200).
 */
function computeSurfaceNormal(
  Ev: SurfaceEvaluators,
  surface: Surface,
  u: number,
  v: number,
  U: readonly [number, number],
  V: readonly [number, number],
  e: SurfaceD1Result,
): Point {
  const lenU = Math.hypot(e.du[0], e.du[1], e.du[2]);
  const lenV = Math.hypot(e.dv[0], e.dv[1], e.dv[2]);
  const uCollapsed = lenU <= POLE_COLLAPSE_REL * (lenV + 1);
  const vCollapsed = lenV <= POLE_COLLAPSE_REL * (lenU + 1);
  const nx = e.du[1] * e.dv[2] - e.du[2] * e.dv[1];
  const ny = e.du[2] * e.dv[0] - e.du[0] * e.dv[2];
  const nz = e.du[0] * e.dv[1] - e.du[1] * e.dv[0];
  const l = Math.hypot(nx, ny, nz);
  if (!uCollapsed && !vCollapsed && l > POLE_COLLAPSE_REL * lenU * lenV) {
    return [nx / l, ny / l, nz / l];
  }
  const h = secondDerivatives(Ev, surface, u, v);
  if (h) {
    const lenUV = Math.hypot(h.duv[0], h.duv[1], h.duv[2]);
    if (uCollapsed && !vCollapsed && lenUV > 0 && lenV > 0) {
      const s = v >= 0.5 * (V[0] + V[1]) ? -1 : 1;
      const lx = s * (h.duv[1] * e.dv[2] - h.duv[2] * e.dv[1]);
      const ly = s * (h.duv[2] * e.dv[0] - h.duv[0] * e.dv[2]);
      const lz = s * (h.duv[0] * e.dv[1] - h.duv[1] * e.dv[0]);
      const ll = Math.hypot(lx, ly, lz);
      if (ll > 1e-12 * lenUV * lenV) return [lx / ll, ly / ll, lz / ll];
    } else if (vCollapsed && !uCollapsed && lenUV > 0 && lenU > 0) {
      const s = u >= 0.5 * (U[0] + U[1]) ? -1 : 1;
      const lx = s * (e.du[1] * h.duv[2] - e.du[2] * h.duv[1]);
      const ly = s * (e.du[2] * h.duv[0] - e.du[0] * h.duv[2]);
      const lz = s * (e.du[0] * h.duv[1] - e.du[1] * h.duv[0]);
      const ll = Math.hypot(lx, ly, lz);
      if (ll > 1e-12 * lenU * lenUV) return [lx / ll, ly / ll, lz / ll];
    }
  }
  if (uCollapsed !== vCollapsed) {
    const uIn = vCollapsed
      ? (u >= 0.5 * (U[0] + U[1]) ? U[1] - 1e-5 * (U[1] - U[0]) : U[0] + 1e-5 * (U[1] - U[0]))
      : u;
    const vIn = uCollapsed
      ? (v >= 0.5 * (V[0] + V[1]) ? V[1] - 1e-5 * (V[1] - V[0]) : V[0] + 1e-5 * (V[1] - V[0]))
      : v;
    const eIn = d1Near(Ev.d1, uIn, vIn, U, V);
    const lu = Math.hypot(eIn.du[0], eIn.du[1], eIn.du[2]);
    const lv = Math.hypot(eIn.dv[0], eIn.dv[1], eIn.dv[2]);
    const lx = eIn.du[1] * eIn.dv[2] - eIn.du[2] * eIn.dv[1];
    const ly = eIn.du[2] * eIn.dv[0] - eIn.du[0] * eIn.dv[2];
    const lz = eIn.du[0] * eIn.dv[1] - eIn.du[1] * eIn.dv[0];
    const ll = Math.hypot(lx, ly, lz);
    if (ll > POLE_COLLAPSE_REL * lu * lv) return [lx / ll, ly / ll, lz / ll];
  }
  return [0, 0, 0];
}

/** The point of `surface` nearest `p`, by Gauss–Newton from a seed (see the options). */
export function closestPointOnSurface(surface: Surface, p: ArrayLike<number>, options: SurfaceClosestOptions = {}): SurfaceClosestPoint {
  const x = p[0], y = p[1], z = p[2];
  const steps = options.iterations ?? 30;
  const cacheable = !options.seed && steps === 30
    && (options.grid === undefined || options.grid === DEFAULT_GRID_N || (typeof options.grid === 'object' && options.grid.surface === surface));
  const needsFp = cacheable || (!options.seed && (options.grid === undefined || options.grid === DEFAULT_GRID_N));
  const fp = needsFp ? surfaceFingerprint(surface) : 0;
  let cache: SurfaceClosestCache | undefined;
  let slot = 0;
  if (cacheable) {
    cache = closestCacheOf(surface, fp);
    slot = hashPoint3Slot(x, y, z);
    const hit = cache.results[slot];
    if (hit && cache.qx[slot] === x && cache.qy[slot] === y && cache.qz[slot] === z) return hit;
  }
  let U: readonly [number, number], V: readonly [number, number], u: number, v: number, E: SurfaceEvaluators | undefined;
  if (options.seed) { const D = surfaceDomain(surface); U = D.u; V = D.v; u = options.seed[0]; v = options.seed[1]; }
  else {
    const G = typeof options.grid === 'object'
      ? options.grid
      : (options.grid === undefined || options.grid === DEFAULT_GRID_N ? defaultSeedGridOf(surface, fp) : surfaceSeedGrid(surface, options.grid));
    const P = G.points;
    if (G.surface === surface && G.evaluators) E = G.evaluators;
    U = G.u; V = G.v;
    let best = 0, bd = Infinity;
    for (let k = 0; k < P.length; k += 3) { const dx = P[k] - x, dy = P[k + 1] - y, dz = P[k + 2] - z, d = dx * dx + dy * dy + dz * dz; if (d < bd) { bd = d; best = k / 3; } }
    u = U[0] + (U[1] - U[0]) * Math.floor(best / (G.n + 1)) / G.n; v = V[0] + (V[1] - V[0]) * (best % (G.n + 1)) / G.n;
  }
  // (The derivatives validated once: the grid's, built for this surface, else this query's own. K8, D185.)
  const Ev = E ?? evaluatorsOf(surface);
  const seedD1 = d1Near(Ev.d1, u, v, U, V);
  const seedLenU = Math.hypot(seedD1.du[0], seedD1.du[1], seedD1.du[2]);
  const seedLenV = Math.hypot(seedD1.dv[0], seedD1.dv[1], seedD1.dv[2]);
  const seedUCollapsed = seedLenU <= POLE_COLLAPSE_REL * (seedLenV + 1);
  const seedVCollapsed = seedLenV <= POLE_COLLAPSE_REL * (seedLenU + 1);

  let solved = refineGaussNewton(surface, Ev, U, V, u, v, x, y, z, steps);

  // Escape collapsed-pole / cone-apex singular Jacobian traps by sweeping interior azimuths
  // slightly off the collapsed boundary before running Gauss–Newton (#5200).
  if (seedUCollapsed && !seedVCollapsed) {
    const spanV = V[1] - V[0];
    const vIn = v >= 0.5 * (V[0] + V[1]) ? V[1] - 1e-3 * spanV : V[0] + 1e-3 * spanV;
    let bestU = u, bestD2 = Infinity;
    for (let k = 0; k <= POLE_AZIMUTH_CANDIDATES; k++) {
      const uk = U[0] + ((U[1] - U[0]) * k) / POLE_AZIMUTH_CANDIDATES;
      const pk = evaluateSurface(surface, uk, vIn);
      const dk = dist2(pk, x, y, z);
      if (dk < bestD2) { bestD2 = dk; bestU = uk; }
    }
    const alt = refineGaussNewton(surface, Ev, U, V, bestU, vIn, x, y, z, steps);
    if (alt.f2 < solved.f2) solved = alt;
  } else if (seedVCollapsed && !seedUCollapsed) {
    const spanU = U[1] - U[0];
    const uIn = u >= 0.5 * (U[0] + U[1]) ? U[1] - 1e-3 * spanU : U[0] + 1e-3 * spanU;
    let bestV = v, bestD2 = Infinity;
    for (let k = 0; k <= POLE_AZIMUTH_CANDIDATES; k++) {
      const vk = V[0] + ((V[1] - V[0]) * k) / POLE_AZIMUTH_CANDIDATES;
      const pk = evaluateSurface(surface, uIn, vk);
      const dk = dist2(pk, x, y, z);
      if (dk < bestD2) { bestD2 = dk; bestV = vk; }
    }
    const alt = refineGaussNewton(surface, Ev, U, V, uIn, bestV, x, y, z, steps);
    if (alt.f2 < solved.f2) solved = alt;
  }

  const normal = computeSurfaceNormal(Ev, surface, solved.u, solved.v, U, V, solved.e);
  const result: SurfaceClosestPoint = {
    u: solved.u,
    v: solved.v,
    point: solved.e.point,
    distance: Math.hypot(solved.e.point[0] - x, solved.e.point[1] - y, solved.e.point[2] - z),
    normal,
    iterations: solved.it,
  };
  if (cache) {
    cache.qx[slot] = x;
    cache.qy[slot] = y;
    cache.qz[slot] = z;
    cache.results[slot] = result;
  }
  return result;
}
