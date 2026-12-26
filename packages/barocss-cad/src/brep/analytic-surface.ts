import { type Revolution } from '../nurbs/surfaces/surface-revolution.js';
import { nurbsOf as surfaceOfFace, type AnalyticSurfaceDescriptor, type BrepFace, senseSign, isNurbsFace } from './brep-core.js';
import { facetPlane } from '../mesh/facet-patch.js';
import { circleOf, polesOf } from './brep-tessellate.js';
import type { CurveRegion2, CurveSegment2, XY } from './curved-arrangement.js';
import { evaluateSurface, surfaceD1Into, surfaceDomain, surfaceEvaluatorInto, makeCurve } from '../core/math.js';
import { linearToleranceMM } from '../numeric-policy.js';
import { add, cross, dot, len, scale, sub, unit, dist, subScaled, dotSub, dir3, neg, triCross, unitCross, div3, reject3, clone3 } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';

export type P3 = Point;
export const TWO_PI = 2 * Math.PI;

export type Plane = { kind: 'plane'; o: P3; n: P3; e1: P3; e2: P3 };
/** Axis a (canonical sign), frame e1, e2 ⊥ a, U = s·r·θ with θ unwrapped about `ref`, V = height along a from c. */
export type Cylinder = { kind: 'cylinder'; mappedChord?: boolean; c: P3; a: P3; e1: P3; e2: P3; r: number; s: 1 | -1; ref: number };
// (ref is reassigned for a full-turn wall: its domain is centred opposite the seam.)
/**
 * Any other smooth surface patch: domain coordinates (ku·u, kv·v), scaled to arc length, with ku < 0 for
 * a reversed face so loops run counter-clockwise in the domain. Points map back by Newton projection.
 */
export type Nurbs = { kind: 'nurbs'; exactDomainMap?: boolean; S: Surface; rev?: Revolution | null; ev: (u: number, v: number) => P3; evInto?: (u: number, v: number, out: Float64Array | number[]) => void; d1Into?: (u: number, v: number, out: Float64Array | number[]) => boolean; ku: number; kv: number; U: [number, number]; V: [number, number]; sense: 1 | -1;
  /** 25 × 25 samples of the patch (made on first use). */
  readonly grid: { p: XY; x: P3; pole?: boolean }[]; last: { p: XY }; size: number;
  /** The box of the control points: the patch lies inside it (positive weights). */
  hullMin: P3; hullMax: P3;
  /** Domain sides collapsed to a point: `along` is the free coordinate (0: x, 1: y), `at` the fixed one (scaled). */
  poles: { along: 0 | 1; at: number; point: P3 }[] };
export type Surf = Plane | Cylinder | Nurbs;

export interface FiniteContactRange { readonly ranges: readonly [number, number][]; readonly owners: readonly string[] }
export interface GFace {
  solid: 0 | 1; surf: Surf; region: CurveRegion2; out: 1 | -1; min: P3; max: P3; name?: string; cuts: CurveSegment2[];
  /** A clipped marched cut against a general patch of the other input. */
  tracedGeneralPair?: boolean;
  /** A clipped cut made against the other input by a supported sphere/cylinder surface pair. */
  sphereCylinderCut?: boolean;
  /** A refused march omitted after the native sphere/cone seam certificate. */
  isolatedSeam?: boolean;
  /** The source face's id. */
  id: string;
  /** Index of the source face in `brep.faces` when extracted by `facesOf` (#5148). */
  srcIdx?: number;
  /** First-class analytic descriptor carried from the source BrepFace when present. */
  analytic?: AnalyticSurfaceDescriptor;
  /** Whole, natively bound cylinder joins inherited from an Exact Sweep, including their planar peers. */
  nativeRulings?: readonly Curve[];
  /** Original tool contact subranges enclosed on this finite, coefficient-bound stock wall. */
  finiteContacts?: ReadonlyMap<Curve, FiniteContactRange>;
  clippedContactOwners?: Set<string>;
  /** Raw 3D boundary edge curves extracted before 2D NURBS domain tabulation. */
  rawEdges3?: readonly Curve3[];
}
/** A 3D curve piece: a segment, or an arc about c in the plane ⊥ n from u through `sweep` (≥ 0, CCW about n). */
export type Curve3 = { kind: 'line'; p: P3; q: P3 } | { kind: 'arc'; c: P3; n: P3; r: number; u: P3; sweep: number }
  /** A smooth curve on the parameter range t0 → t1 (either order). */
  | { kind: 'param'; at: (t: number) => P3; t0: number; t1: number; /** `at` is an exact curve (a line or arc's map onto a general face), not a fit. */ exact?: boolean; /** `at` is this input edge's curve (t its own parameter): its pieces stay it, exactly (D90). */ src?: Curve };
export const paramAt = (k: Extract<Curve3, { kind: 'param' }>, u: number) => k.at(k.t0 + (k.t1 - k.t0) * u);
export const arcAt = (k: Extract<Curve3, { kind: 'arc' }>, phi: number): P3 => {
  const r = k.r, cp = r * Math.cos(phi), sp = r * Math.sin(phi);
  const ux = k.u[0], uy = k.u[1], uz = k.u[2];
  const nx = k.n[0], ny = k.n[1], nz = k.n[2];
  const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux;
  return [k.c[0] + (ux * cp + vx * sp), k.c[1] + (uy * cp + vy * sp), k.c[2] + (uz * cp + vz * sp)];
};

const _paramD1 = new Float64Array(9), _paramP0 = new Float64Array(3), _paramP1 = new Float64Array(3), _paramP2 = new Float64Array(3);
const _normD1 = new Float64Array(9), _normP0 = new Float64Array(3), _normP1 = new Float64Array(3), _normP2 = new Float64Array(3);
const _extP0 = new Float64Array(3), _extP1 = new Float64Array(3), _extP2 = new Float64Array(3);
const _lenP0 = new Float64Array(3), _lenP1 = new Float64Array(3);
const _planeD1 = new Float64Array(9), _planeP0 = new Float64Array(3), _planeP1 = new Float64Array(3), _planeP2 = new Float64Array(3);
const CORNER_NUDGES: readonly (readonly [number, number])[] = [
  [1e-3, 1e-3], [1e-2, 1e-2], [5e-2, 5e-2], [1e-1, 1e-1],
  [1e-2, 0], [0, 1e-2], [5e-2, 0], [0, 5e-2], [1e-1, 0], [0, 1e-1],
];
const PLANE_CHECK_FRACS: readonly number[] = [0.02, 0.15, 0.35, 0.5, 0.65, 0.85, 0.98];
const packedGridCache = new WeakMap<Nurbs, Float64Array>();
function packedGridOf(s: Nurbs): Float64Array {
  let buf = packedGridCache.get(s);
  if (buf) return buf;
  const grid = s.grid;
  let count = 0;
  for (let i = 0; i < grid.length; i++) if (!grid[i].pole) count++;
  buf = new Float64Array(count * 5);
  let o = 0;
  for (let i = 0; i < grid.length; i++) {
    const g = grid[i];
    if (g.pole) continue;
    buf[o] = g.p[0]; buf[o + 1] = g.p[1];
    buf[o + 2] = g.x[0]; buf[o + 3] = g.x[1]; buf[o + 4] = g.x[2];
    o += 5;
  }
  packedGridCache.set(s, buf);
  return buf;
}

function evalNurbsFD(
  s: Nurbs, a: number, b: number, h: number,
  out: Float64Array, p0: Float64Array, p1: Float64Array, p2: Float64Array,
): void {
  const uSpan = s.U[1] - s.U[0], vSpan = s.V[1] - s.V[0];
  const ia = a + h * uSpan <= s.U[1] ? a + h * uSpan : a - h * uSpan;
  const ib = b + h * vSpan <= s.V[1] ? b + h * vSpan : b - h * vSpan;
  const invDa = 1 / (ia - a), invDb = 1 / (ib - b);
  const evInto = s.evInto;
  if (evInto) {
    // Evaluate (ia, b) -> (a, b) -> (a, ib) so call 2 hits the cached V basis and call 3 hits the cached U basis (4 vs 5 basis evals).
    evInto(ia, b, p1); evInto(a, b, p0); evInto(a, ib, p2);
    out[0] = p0[0]; out[1] = p0[1]; out[2] = p0[2];
    out[3] = (p1[0] - p0[0]) * invDa; out[4] = (p1[1] - p0[1]) * invDa; out[5] = (p1[2] - p0[2]) * invDa;
    out[6] = (p2[0] - p0[0]) * invDb; out[7] = (p2[1] - p0[1]) * invDb; out[8] = (p2[2] - p0[2]) * invDb;
    return;
  }
  const q = s.ev(a, b), qu = s.ev(ia, b), qv = s.ev(a, ib);
  out[0] = q[0]; out[1] = q[1]; out[2] = q[2];
  out[3] = (qu[0] - q[0]) * invDa; out[4] = (qu[1] - q[1]) * invDa; out[5] = (qu[2] - q[2]) * invDa;
  out[6] = (qv[0] - q[0]) * invDb; out[7] = (qv[1] - q[1]) * invDb; out[8] = (qv[2] - q[2]) * invDb;
}

export function nurbsOf(S: Surface, sense: 1 | -1): Nurbs {
  const { u: U, v: V } = surfaceDomain(S), evInto = surfaceEvaluatorInto(S);
  const tmp = new Float64Array(3);
  const at = (u: number, v: number): P3 => { evInto(u, v, tmp); return clone3(tmp); };
  let Lu = 0, Lv = 0;
  const uSpan = U[1] - U[0], vSpan = V[1] - V[0];
  for (let i = 0; i < 8; i++) {
    const b = V[0] + vSpan * (i + 0.5) / 8;
    evInto(U[0], b, _lenP1);
    let px = _lenP1[0], py = _lenP1[1], pz = _lenP1[2];
    for (let k = 0; k < 8; k++) {
      evInto(k === 7 ? U[1] : U[0] + uSpan * (k + 1) / 8, b, _lenP0);
      const qx = _lenP0[0], qy = _lenP0[1], qz = _lenP0[2];
      Lu += Math.hypot(qx - px, qy - py, qz - pz) / 8;
      px = qx; py = qy; pz = qz;
    }
  }
  for (let i = 0; i < 8; i++) {
    const a = U[0] + uSpan * (i + 0.5) / 8;
    evInto(a, V[0], _lenP1);
    let px = _lenP1[0], py = _lenP1[1], pz = _lenP1[2];
    for (let k = 0; k < 8; k++) {
      evInto(a, k === 7 ? V[1] : V[0] + vSpan * (k + 1) / 8, _lenP0);
      const qx = _lenP0[0], qy = _lenP0[1], qz = _lenP0[2];
      Lv += Math.hypot(qx - px, qy - py, qz - pz) / 8;
      px = qx; py = qy; pz = qz;
    }
  }
  const ku = sense * (Lu || 1) / (U[1] - U[0]), kv = (Lv || 1) / (V[1] - V[0]);
  const poles = polesOf(S).map(q => ({ along: q.along, at: q.along === 0 ? q.at * kv : q.at * ku, point: q.point as P3 }));
  const hullMin: P3 = [Infinity, Infinity, Infinity], hullMax: P3 = [-Infinity, -Infinity, -Infinity];
  for (const row of S.controlPoints) for (const q of row) for (let k = 0; k < 3; k++) { if (q[k] < hullMin[k]) hullMin[k] = q[k]; if (q[k] > hullMax[k]) hullMax[k] = q[k]; }
  let grid: { p: XY; x: P3; pole?: boolean }[] | null = null;
  let d1: ((u: number, v: number, out: Float64Array | number[]) => boolean) | null = null;
  return { kind: 'nurbs', S, ev: at, evInto, get d1Into() { return d1 ??= surfaceD1Into(S); }, ku, kv, U: [U[0], U[1]], V: [V[0], V[1]], sense, last: { p: [(U[0] + U[1]) / 2, (V[0] + V[1]) / 2] }, size: Math.max(Lu, Lv), poles, hullMin, hullMax,
    get grid() { return grid ??= gridOf(at, U, V, poles, Math.max(Lu, Lv)); } };
}
/** 25 × 25 samples of a patch, those at a collapsed side marked (their free parameter is arbitrary). */
function gridOf(at: (u: number, v: number) => P3, U: readonly number[], V: readonly number[], poles: readonly { point: P3 }[], size: number): { p: XY; x: P3; pole?: boolean }[] {
  const grid: { p: XY; x: P3; pole?: boolean }[] = [];
  // (The last row at the domain's end itself: U0 + (U1 − U0)·24/24 can round past it.)
  for (let i = 0; i <= 24; i++) for (let j = 0; j <= 24; j++) { const a = i === 24 ? U[1] : U[0] + (U[1] - U[0]) * i / 24, b = j === 24 ? V[1] : V[0] + (V[1] - V[0]) * j / 24; grid.push({ p: [a, b], x: at(a, b) }); }
  for (const g of grid) g.pole = poles.some(o => dist(o.point, g.x) <= 1e-12 * (size + 1));
  return grid;
}
const NURBS_PARAM_CACHE_BITS = 10;
const NURBS_PARAM_CACHE_SIZE = 1 << NURBS_PARAM_CACHE_BITS;
const NURBS_PARAM_CACHE_MASK = NURBS_PARAM_CACHE_SIZE - 1;
const _npHashBuf = new ArrayBuffer(24);
const _npHashF64 = new Float64Array(_npHashBuf);
const _npHashU32 = new Uint32Array(_npHashBuf);

function nurbsParamSlot(x0: number, x1: number, x2: number): number {
  _npHashF64[0] = x0 === 0 ? 0 : x0;
  _npHashF64[1] = x1 === 0 ? 0 : x1;
  _npHashF64[2] = x2 === 0 ? 0 : x2;
  let h = _npHashU32[0] ^ Math.imul(_npHashU32[1], 0x85ebca6b);
  h = Math.imul(h ^ _npHashU32[2], 0x9e3779b1) ^ Math.imul(_npHashU32[3], 0xc2b2ae35);
  h = Math.imul(h ^ _npHashU32[4], 0x27d4eb2f) ^ _npHashU32[5];
  return (Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> (32 - NURBS_PARAM_CACHE_BITS)) & NURBS_PARAM_CACHE_MASK;
}

interface NurbsParamCache {
  queries: number;
  qx?: Float64Array;
  qy?: Float64Array;
  qz?: Float64Array;
  cu?: Float64Array;
  cv?: Float64Array;
  valid?: Uint8Array;
}

const nurbsParamCaches = new WeakMap<Nurbs, NurbsParamCache>();

/**
 * Surface parameters of the point of a NURBS patch nearest x. Newton from the last answer; a point it
 * puts on the surface is accepted at once (the parameters of a surface point are unique), anything
 * else is retried from the nearest grid point.
 */
export function nurbsParam(s: Nurbs, x: P3, hint?: { p: XY }): XY {
  const x0 = x[0], x1 = x[1], x2 = x[2];
  let pc = nurbsParamCaches.get(s);
  if (!pc) { pc = { queries: 0 }; nurbsParamCaches.set(s, pc); }
  pc.queries++;
  let slot = -1;
  if (pc.queries > 4) {
    if (!pc.valid) {
      pc.qx = new Float64Array(NURBS_PARAM_CACHE_SIZE);
      pc.qy = new Float64Array(NURBS_PARAM_CACHE_SIZE);
      pc.qz = new Float64Array(NURBS_PARAM_CACHE_SIZE);
      pc.cu = new Float64Array(NURBS_PARAM_CACHE_SIZE);
      pc.cv = new Float64Array(NURBS_PARAM_CACHE_SIZE);
      pc.valid = new Uint8Array(NURBS_PARAM_CACHE_SIZE);
    }
    slot = nurbsParamSlot(x0, x1, x2);
    if (pc.valid[slot] && pc.qx![slot] === x0 && pc.qy![slot] === x1 && pc.qz![slot] === x2) {
      const hit: XY = [pc.cu![slot], pc.cv![slot]];
      if (hint) hint.p = hit;
      s.last.p = hit;
      return hit;
    }
  }
  const u0 = s.U[0], u1 = s.U[1], v0 = s.V[0], v1 = s.V[1];
  const tolU = 1e-14 * (u1 - u0), tolV = 1e-14 * (v1 - v0);
  const acceptDist = 1e-9 * s.size;
  const evInto = s.evInto;
  const d1Into = s.d1Into;
  let lastDist = Infinity;
  let lastSingular = false;
  const newton = (startA: number, startB: number): XY => {
    let a = startA, b = startB;
    lastDist = Infinity;
    lastSingular = false;
    for (let it = 0; it < 30; it++) {
      if (!d1Into || !d1Into(a, b, _paramD1)) {
        evalNurbsFD(s, a, b, 1e-7, _paramD1, _paramP0, _paramP1, _paramP2);
      }
      const rx = x0 - _paramD1[0], ry = x1 - _paramD1[1], rz = x2 - _paramD1[2];
      const sux = _paramD1[3], suy = _paramD1[4], suz = _paramD1[5];
      const svx = _paramD1[6], svy = _paramD1[7], svz = _paramD1[8];
      const g11 = sux * sux + suy * suy + suz * suz;
      const g12 = sux * svx + suy * svy + suz * svz;
      const g22 = svx * svx + svy * svy + svz * svz;
      const r1 = rx * sux + ry * suy + rz * suz;
      const r2 = rx * svx + ry * svy + rz * svz;
      const det = g11 * g22 - g12 * g12;
      let da: number, db: number;
      if (Math.abs(det) > 1e-12 * g11 * g22 && Math.abs(det) > 1e-300) {
        da = (r1 * g22 - r2 * g12) / det;
        db = (g11 * r2 - g12 * r1) / det;
      } else if (g11 >= g22 && g11 > 1e-300) {
        lastSingular = true;
        da = r1 / g11;
        db = 0;
      } else if (g22 > 1e-300) {
        lastSingular = true;
        da = 0;
        db = r2 / g22;
      } else {
        lastSingular = true;
        lastDist = Math.hypot(rx, ry, rz);
        break;
      }
      const na = Math.min(u1, Math.max(u0, a + da)), nb = Math.min(v1, Math.max(v0, b + db));
      const unchanged = na === a && nb === b;
      a = na; b = nb;
      if (unchanged || (Math.abs(da) < tolU && Math.abs(db) < tolV)) {
        if (unchanged) {
          lastDist = Math.hypot(rx, ry, rz);
        } else {
          const d0 = Math.hypot(rx, ry, rz);
          if (d0 <= 0.5 * acceptDist) lastDist = d0;
        }
        break;
      }
    }
    return [a, b];
  };
  const near = (p: XY): number => {
    if (evInto) { evInto(p[0], p[1], _paramP0); return Math.hypot(_paramP0[0] - x0, _paramP0[1] - x1, _paramP0[2] - x2); }
    const q = s.ev(p[0], p[1]);
    return Math.hypot(q[0] - x0, q[1] - x1, q[2] - x2);
  };
  const from = hint ?? s.last;
  let bestP = newton(from.p[0], from.p[1]);
  let bestDist = lastDist <= acceptDist ? lastDist : near(bestP);
  if (bestDist > acceptDist) {
    // (Grid points at a pole are skipped: their free parameter is arbitrary.)
    const buf = packedGridOf(s);
    if (buf.length > 0) {
      let bestU = buf[0], bestV = buf[1], d = Infinity;
      for (let i = 0; i < buf.length; i += 5) {
        const dx = buf[i + 2] - x0, dy = buf[i + 3] - x1, dz = buf[i + 4] - x2;
        const e = dx * dx + dy * dy + dz * dz;
        if (e < d) { d = e; bestU = buf[i]; bestV = buf[i + 1]; }
      }
      const q = newton(bestU, bestV);
      const dq = lastDist < bestDist ? lastDist : near(q);
      if (dq < bestDist) { bestP = q; bestDist = dq; }
      if (bestDist > acceptDist) {
        // When closest grid seed sits on a singular boundary/corner (e.g., 180-deg crease vertex),
        // probe nearby interior offsets to escape the rank-deficient Jacobian.
        const du = u1 - u0, dv = v1 - v0;
        const onBoundary = bestU <= u0 + 1e-12 * du || bestU >= u1 - 1e-12 * du || bestV <= v0 + 1e-12 * dv || bestV >= v1 - 1e-12 * dv;
        if (lastSingular || (onBoundary && bestDist < 1e-3 * s.size)) {
          const sx = bestU > (u0 + u1) * 0.5 ? -1 : 1;
          const sy = bestV > (v0 + v1) * 0.5 ? -1 : 1;
          for (let i = 0; i < CORNER_NUDGES.length && bestDist > acceptDist; i++) {
            const nu = Math.min(u1, Math.max(u0, bestU + sx * CORNER_NUDGES[i][0] * du));
            const nv = Math.min(v1, Math.max(v0, bestV + sy * CORNER_NUDGES[i][1] * dv));
            const qn = newton(nu, nv);
            const dqn = lastDist < bestDist ? lastDist : near(qn);
            if (dqn < bestDist) { bestP = qn; bestDist = dqn; }
          }
        }
      }
    }
  }
  from.p = bestP; if (hint) s.last.p = bestP;
  if (slot >= 0) {
    pc.qx![slot] = x0;
    pc.qy![slot] = x1;
    pc.qz![slot] = x2;
    pc.cu![slot] = bestP[0];
    pc.cv![slot] = bestP[1];
    pc.valid![slot] = 1;
  }
  return bestP;
}
export const nurbsNormal = (s: Nurbs, p: XY): P3 => {
  const d1Into = s.d1Into;
  if (d1Into && d1Into(p[0], p[1], _normD1)) {
    const sux = _normD1[3], suy = _normD1[4], suz = _normD1[5];
    const svx = _normD1[6], svy = _normD1[7], svz = _normD1[8];
    const nx = suy * svz - suz * svy, ny = suz * svx - sux * svz, nz = sux * svy - suy * svx;
    const l = Math.hypot(nx, ny, nz);
    if (l > 1e-20) return [nx / l, ny / l, nz / l];
  }
  evalNurbsFD(s, p[0], p[1], 1e-6, _normD1, _normP0, _normP1, _normP2);
  const sux = _normD1[3], suy = _normD1[4], suz = _normD1[5];
  const svx = _normD1[6], svy = _normD1[7], svz = _normD1[8];
  const nx = suy * svz - suz * svy, ny = suz * svx - sux * svz, nz = sux * svy - suy * svx;
  const l = Math.hypot(nx, ny, nz) || 1;
  return [nx / l, ny / l, nz / l];
};

export function canonicalFrame(axis: P3): { a: P3; e1: P3; e2: P3 } {
  const big = [0, 1, 2].reduce((m, i) => Math.abs(axis[i]) > Math.abs(axis[m]) ? i : m, 0), a = unit(axis[big] > 0 ? axis : neg(axis));
  let e1: P3 = [1 - a[0] * a[0], -a[0] * a[1], -a[0] * a[2]];
  if (len(e1) < 0.5) e1 = [-a[1] * a[0], 1 - a[1] * a[1], -a[1] * a[2]];
  e1 = unit(e1); return { a, e1, e2: cross(a, e1) };
}
/** x in [−π, π). */
export const wrap = (x: number): number => ((x + Math.PI) % TWO_PI + TWO_PI) % TWO_PI - Math.PI;
export function to2XYZInto(f: { surf: Surf }, x0: number, x1: number, x2: number, out: [number, number]): void {
  const s = f.surf;
  if (s.kind === 'plane') {
    const dx = x0 - s.o[0], dy = x1 - s.o[1], dz = x2 - s.o[2];
    out[0] = dx * s.e1[0] + dy * s.e1[1] + dz * s.e1[2];
    out[1] = dx * s.e2[0] + dy * s.e2[1] + dz * s.e2[2];
    return;
  }
  if (s.kind === 'cylinder') {
    const dx = x0 - s.c[0], dy = x1 - s.c[1], dz = x2 - s.c[2];
    const th = Math.atan2(dx * s.e2[0] + dy * s.e2[1] + dz * s.e2[2], dx * s.e1[0] + dy * s.e1[1] + dz * s.e1[2]);
    out[0] = s.s * s.r * (s.ref + wrap(th - s.ref));
    out[1] = dx * s.a[0] + dy * s.a[1] + dz * s.a[2];
    return;
  }
  const p = nurbsParam(s, [x0, x1, x2]);
  out[0] = p[0] * s.ku; out[1] = p[1] * s.kv;
}
export function to2(f: { surf: Surf }, x: P3, hint?: { p: XY }): XY {
  const s = f.surf;
  if (s.kind === 'plane') {
    const dx = x[0] - s.o[0], dy = x[1] - s.o[1], dz = x[2] - s.o[2];
    return [dx * s.e1[0] + dy * s.e1[1] + dz * s.e1[2], dx * s.e2[0] + dy * s.e2[1] + dz * s.e2[2]];
  }
  if (s.kind === 'nurbs') { const p = nurbsParam(s, x, hint); return [p[0] * s.ku, p[1] * s.kv]; }
  const dx = x[0] - s.c[0], dy = x[1] - s.c[1], dz = x[2] - s.c[2];
  const th = Math.atan2(dx * s.e2[0] + dy * s.e2[1] + dz * s.e2[2], dx * s.e1[0] + dy * s.e1[1] + dz * s.e1[2]);
  return [s.s * s.r * (s.ref + wrap(th - s.ref)), dx * s.a[0] + dy * s.a[1] + dz * s.a[2]];
}
export function to3(f: { surf: Surf }, p: XY): P3 {
  const s = f.surf;
  if (s.kind === 'plane') {
    const p0 = p[0], p1 = p[1];
    return [s.o[0] + s.e1[0] * p0 + s.e2[0] * p1, s.o[1] + s.e1[1] * p0 + s.e2[1] * p1, s.o[2] + s.e1[2] * p0 + s.e2[2] * p1];
  }
  if (s.kind === 'nurbs') return s.ev(Math.min(s.U[1], Math.max(s.U[0], p[0] / s.ku)), Math.min(s.V[1], Math.max(s.V[0], p[1] / s.kv)));
  const th = p[0] / (s.s * s.r), p1 = p[1], rc = s.r * Math.cos(th), rs = s.r * Math.sin(th);
  return [s.c[0] + s.a[0] * p1 + s.e1[0] * rc + s.e2[0] * rs, s.c[1] + s.a[1] * p1 + s.e1[1] * rc + s.e2[1] * rs, s.c[2] + s.a[2] * p1 + s.e1[2] * rc + s.e2[2] * rs];
}
/**
 * A patch continued past its domain by its tangent plane at the nearest domain point (C¹ across the
 * edge, so Newton's method converges on points just outside; marching then stops at the edge itself).
 */
export function to3Extended(f: { surf: Surf }, p: XY): P3 {
  const s = f.surf;
  if (s.kind !== 'nurbs') return to3(f, p);
  const u = p[0] / s.ku, v = p[1] / s.kv, cu = Math.min(s.U[1], Math.max(s.U[0], u)), cv = Math.min(s.V[1], Math.max(s.V[0], v));
  if (cu === u && cv === v) return s.ev(cu, cv);
  const h = 1e-7, du = u - cu, dv = v - cv;
  const evInto = s.evInto;
  if (evInto) {
    // When du !== 0, evaluate (ia, cv) before (cu, cv) so (cu, cv) hits cached cv and any subsequent (cu, ib) hits cached cu.
    let invDa = 0;
    if (du !== 0) {
      const hu = h * (s.U[1] - s.U[0]);
      const ia = cu + hu <= s.U[1] ? cu + hu : cu - hu;
      invDa = 1 / (ia - cu);
      evInto(ia, cv, _extP1);
    }
    evInto(cu, cv, _extP0);
    const x0 = _extP0[0], x1 = _extP0[1], x2 = _extP0[2];
    let rx = x0, ry = x1, rz = x2;
    if (du !== 0) {
      rx += (_extP1[0] - x0) * invDa * du; ry += (_extP1[1] - x1) * invDa * du; rz += (_extP1[2] - x2) * invDa * du;
    }
    if (dv !== 0) {
      const hv = h * (s.V[1] - s.V[0]);
      const ib = cv + hv <= s.V[1] ? cv + hv : cv - hv;
      const invDb = 1 / (ib - cv);
      evInto(cu, ib, _extP2);
      rx += (_extP2[0] - x0) * invDb * dv; ry += (_extP2[1] - x1) * invDb * dv; rz += (_extP2[2] - x2) * invDb * dv;
    }
    return [rx, ry, rz];
  }
  const x = s.ev(cu, cv);
  let rx = x[0], ry = x[1], rz = x[2];
  if (du !== 0) {
    const hu = h * (s.U[1] - s.U[0]);
    const ia = cu + hu <= s.U[1] ? cu + hu : cu - hu;
    const invDa = 1 / (ia - cu), qu = s.ev(ia, cv);
    rx += (qu[0] - x[0]) * invDa * du; ry += (qu[1] - x[1]) * invDa * du; rz += (qu[2] - x[2]) * invDa * du;
  }
  if (dv !== 0) {
    const hv = h * (s.V[1] - s.V[0]);
    const ib = cv + hv <= s.V[1] ? cv + hv : cv - hv;
    const invDb = 1 / (ib - cv), qv = s.ev(cu, ib);
    rx += (qv[0] - x[0]) * invDb * dv; ry += (qv[1] - x[1]) * invDb * dv; rz += (qv[2] - x[2]) * invDb * dv;
  }
  return [rx, ry, rz];
}
/** Outward normal of the face's material at x. */
export function normalOut(f: GFace, x: P3): P3 {
  const s = f.surf;
  if (s.kind === 'plane') return scale(s.n, f.out);
  if (s.kind === 'nurbs') return scale(nurbsNormal(s, nurbsParam(s, x)), s.sense * f.out);
  const d = sub(x, s.c), radial = unit(subScaled(d, s.a, dot(d, s.a)));
  return scale(radial, s.s * f.out);
}

function analyticConsistentWithFace(face: BrepFace, tol: number): boolean {
  const d = face.analytic;
  if (!d) return false;
  if (!isNurbsFace(face)) return true;
  const S = face.surface, sign = senseSign(face.sense);
  const checkTol = Math.max(tol, 1e-7);
  if (d.kind === 'plane') {
    const n = unit(d.normal);
    if (S.degreeU === 1 && S.degreeV === 1 && S.controlPoints.length === 2 && S.controlPoints[0].length === 2) {
      const [[p00, p01], [p10, p11]] = S.controlPoints as P3[][];
      if (Math.abs(dotSub(p00, d.origin, n)) > checkTol
        || Math.abs(dotSub(p01, d.origin, n)) > checkTol
        || Math.abs(dotSub(p10, d.origin, n)) > checkTol
        || Math.abs(dotSub(p11, d.origin, n)) > checkTol) return false;
      const cr = cross(add(sub(p10, p00), sub(p11, p01)), add(sub(p01, p00), sub(p11, p10)));
      const crLen = len(cr);
      if (crLen > 1e-12 && dot(scale(cr, sign / crLen), n) < 0.9) return false;
      return true;
    }
    const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(S);
    const um = (u0 + u1) / 2, vm = (v0 + v1) / 2;
    const centre = evaluateSurface(S, um, vm);
    if (Math.abs(dotSub(centre, d.origin, n)) > checkTol) return false;
    const du = 1e-6 * (u1 - u0), dv = 1e-6 * (v1 - v0);
    const cr = triCross(centre, evaluateSurface(S, um + du, vm), evaluateSurface(S, um, vm + dv));
    const crLen = len(cr);
    if (crLen > 1e-12 && dot(scale(cr, sign / crLen), n) < 0.9) return false;
    return true;
  }
  if (d.kind === 'cylinder') {
    const a = unit(d.axis);
    const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(S);
    const um = (u0 + u1) / 2, vm = (v0 + v1) / 2;
    const centre = evaluateSurface(S, um, vm);
    const off = sub(centre, d.origin);
    const radVec = reject3(off, a);
    const radLen = len(radVec);
    if (Math.abs(radLen - d.radius) > Math.max(checkTol, 1e-4 * d.radius)) return false;
    const du = 1e-6 * (u1 - u0), dv = 1e-6 * (v1 - v0);
    const cr = triCross(centre, evaluateSurface(S, um + du, vm), evaluateSurface(S, um, vm + dv));
    const crLen = len(cr);
    if (crLen > 1e-12 && radLen > 1e-12 && dot(scale(cr, sign / crLen), div3(radVec, radLen)) * d.outward < 0.9) return false;
    return true;
  }
  return true;
}

/**
 * Recognizes a non-folded planar higher-degree NURBS patch (such as a SubD flat creased cap) as an analytic Plane.
 * Convex-hull safety relies on strictly positive finite weights; interior D1 samples reject folded planar maps.
 */
function planarNurbsOf(S: Surface, sign: 1 | -1, tol: number): Plane | null {
  if (S.degreeU < 1 || S.degreeV < 1) return null;
  const rows = S.controlPoints, weights = S.weights;
  if (rows.length < 2 || !rows[0] || rows[0].length < 2) return null;
  let sx = 0, sy = 0, sz = 0, count = 0;
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r], wRow = weights[r];
    if (!wRow || row.length !== wRow.length) return null;
    for (let c = 0; c < row.length; c++) {
      const w = wRow[c];
      if (!Number.isFinite(w) || w <= 0) return null;
      const p = row[c];
      sx += p[0]; sy += p[1]; sz += p[2]; count++;
    }
  }
  if (count < 3) return null;
  const ox = sx / count, oy = sy / count, oz = sz / count;
  let ax = ox, ay = oy, az = oz, bestR2 = -1;
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    for (let c = 0; c < row.length; c++) {
      const p = row[c], dx = p[0] - ox, dy = p[1] - oy, dz = p[2] - oz;
      const r2 = dx * dx + dy * dy + dz * dz;
      if (r2 > bestR2) { bestR2 = r2; ax = p[0]; ay = p[1]; az = p[2]; }
    }
  }
  if (!(bestR2 > tol * tol)) return null;
  const la = Math.sqrt(bestR2);
  const e1x = (ax - ox) / la, e1y = (ay - oy) / la, e1z = (az - oz) / la;
  let nx = 0, ny = 0, nz = 0, bestC2 = -1;
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    for (let c = 0; c < row.length; c++) {
      const p = row[c], dx = p[0] - ox, dy = p[1] - oy, dz = p[2] - oz;
      const cx = e1y * dz - e1z * dy, cy = e1z * dx - e1x * dz, cz = e1x * dy - e1y * dx;
      const c2 = cx * cx + cy * cy + cz * cz;
      if (c2 > bestC2) { bestC2 = c2; nx = cx; ny = cy; nz = cz; }
    }
  }
  if (!(bestC2 > tol * tol)) return null;
  const ln = Math.sqrt(bestC2);
  nx /= ln; ny /= ln; nz /= ln;
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    for (let c = 0; c < row.length; c++) {
      const p = row[c];
      if (Math.abs((p[0] - ox) * nx + (p[1] - oy) * ny + (p[2] - oz) * nz) > tol) return null;
    }
  }
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(S);
  const spanU = u1 - u0, spanV = v1 - v0;
  if (!(spanU > 0 && spanV > 0)) return null;
  const d1 = surfaceD1Into(S), ev = surfaceEvaluatorInto(S);
  const hu = 1e-7 * spanU, hv = 1e-7 * spanV;
  let dirSign = 0;
  for (let i = 0; i < PLANE_CHECK_FRACS.length; i++) {
    const u = u0 + PLANE_CHECK_FRACS[i] * spanU;
    for (let j = 0; j < PLANE_CHECK_FRACS.length; j++) {
      const v = v0 + PLANE_CHECK_FRACS[j] * spanV;
      let sux: number, suy: number, suz: number, svx: number, svy: number, svz: number;
      if (d1(u, v, _planeD1)) {
        sux = _planeD1[3]; suy = _planeD1[4]; suz = _planeD1[5];
        svx = _planeD1[6]; svy = _planeD1[7]; svz = _planeD1[8];
      } else {
        const ua = u + hu <= u1 ? u + hu : u - hu, va = v + hv <= v1 ? v + hv : v - hv;
        ev(u, v, _planeP0); ev(ua, v, _planeP1); ev(u, va, _planeP2);
        const invDu = 1 / (ua - u), invDv = 1 / (va - v);
        sux = (_planeP1[0] - _planeP0[0]) * invDu; suy = (_planeP1[1] - _planeP0[1]) * invDu; suz = (_planeP1[2] - _planeP0[2]) * invDu;
        svx = (_planeP2[0] - _planeP0[0]) * invDv; svy = (_planeP2[1] - _planeP0[1]) * invDv; svz = (_planeP2[2] - _planeP0[2]) * invDv;
      }
      const g11 = sux * sux + suy * suy + suz * suz;
      const g22 = svx * svx + svy * svy + svz * svz;
      const crx = suy * svz - suz * svy, cry = suz * svx - sux * svz, crz = sux * svy - suy * svx;
      const cLen = Math.hypot(crx, cry, crz);
      if (!(g11 > 0 && g22 > 0 && cLen > 1e-9 * Math.sqrt(g11 * g22))) return null;
      const dotN = (crx * nx + cry * ny + crz * nz) / cLen;
      if (Math.abs(dotN) < 1 - 1e-6) return null;
      const sampleSign = dotN > 0 ? 1 : -1;
      if (dirSign === 0) dirSign = sampleSign;
      else if (dirSign !== sampleSign) return null;
    }
  }
  if (dirSign === 0) return null;
  const orient = sign * dirSign;
  const rx = nx * orient, ry = ny * orient, rz = nz * orient;
  const n: P3 = [rx === 0 ? 0 : rx, ry === 0 ? 0 : ry, rz === 0 ? 0 : rz];
  const e1: P3 = [e1x === 0 ? 0 : e1x, e1y === 0 ? 0 : e1y, e1z === 0 ? 0 : e1z];
  return { kind: 'plane', o: [ox, oy, oz], n, e1, e2: unitCross(n, e1) };
}

export function surfaceOf(face: BrepFace, tol: number, promotePlanarNurbs = false): Surf {
  const S = surfaceOfFace(face, 'analytic Boolean'), sign = senseSign(face.sense);
  if (face.analytic && analyticConsistentWithFace(face, tol)) {
    const d = face.analytic;
    if (d.kind === 'plane') {
      if (S.degreeU === 1 && S.degreeV === 1 && S.controlPoints.length === 2 && S.controlPoints[0].length === 2) {
        const [[p00, p01], [p10, p11]] = S.controlPoints as P3[][], e1 = dir3(p10, p00);
        const rawN = scale(unitCross(add(sub(p10, p00), sub(p11, p01)), add(sub(p01, p00), sub(p11, p10))), sign);
        const n: P3 = [rawN[0] === 0 ? 0 : rawN[0], rawN[1] === 0 ? 0 : rawN[1], rawN[2] === 0 ? 0 : rawN[2]];
        // Check all 3 corner offsets against n (dot(p11 - p00, n) is identically 0 since u + v = 2(p11 - p00), #4343).
        const maxPlanarityErr = Math.max(
          Math.abs(dotSub(p10, p00, n)),
          Math.abs(dotSub(p01, p00, n)),
          Math.abs(dotSub(p11, p00, n)),
        );
        if (maxPlanarityErr <= tol) return { kind: 'plane', o: p00, n, e1, e2: unitCross(n, e1) };
      }
      const n = unit(d.normal);
      const e1 = d.xAxis && len(d.xAxis) > 1e-12 && Math.abs(dot(unit(d.xAxis), n)) < 1e-6 ? unit(d.xAxis) : canonicalFrame(n).e1;
      return { kind: 'plane', o: d.origin, n, e1, e2: unitCross(n, e1) };
    }
    if (d.kind === 'cylinder' && S.degreeV === 1 && S.controlPoints[0]?.length === 2) {
      const base: Curve = makeCurve('base', S.degreeU, S.knotsU, S.controlPoints.map(r => r[0]), S.weights.map(w => w[0]));
      const circle = circleOf(base);
      const { a, e1, e2 } = canonicalFrame(d.axis);
      const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(S);
      const centre = evaluateSurface(S, (u0 + u1) / 2, (v0 + v1) / 2);
      const c = circle ? circle.c : d.origin;
      const r = circle ? circle.r : d.radius;
      const off = sub(centre, c);
      return { kind: 'cylinder', c, a, e1, e2, r, s: d.outward, ref: Math.atan2(dot(off, e2), dot(off, e1)) };
    }
    return nurbsOf(S, sign as 1 | -1);
  }
  if (S.degreeU === 1 && S.degreeV === 1 && S.controlPoints.length === 2 && S.controlPoints[0].length === 2) {
    // (The normal from the corners, ∂u × ∂v at the centre: a difference quotient over a sliver's width loses
    // digits, and a tilted plane no longer closes the shell.)
    const [[p00, p01], [p10, p11]] = S.controlPoints as P3[][], e1 = dir3(p10, p00);
    const rawN = scale(unitCross(add(sub(p10, p00), sub(p11, p01)), add(sub(p01, p00), sub(p11, p10))), sign);
    const n: P3 = [rawN[0] === 0 ? 0 : rawN[0], rawN[1] === 0 ? 0 : rawN[1], rawN[2] === 0 ? 0 : rawN[2]];
    const e2 = cross(n, e1);
    // Twisted bilinear (hyperbolic paraboloid) patches have dot(p11 - p00, n) === 0 identically because
    // u + v = 2(p11 - p00), so check p10/p01 offsets and route non-planar twisted patches to general NURBS (#4343).
    const maxPlanarityErr = Math.max(
      Math.abs(dotSub(p10, p00, n)),
      Math.abs(dotSub(p01, p00, n)),
      Math.abs(dotSub(p11, p00, n)),
    );
    if (maxPlanarityErr > tol || !(len(e2) > 1e-12)) return nurbsOf(S, sign as 1 | -1);
    return { kind: 'plane', o: p00, n, e1, e2: unit(e2) };
  }
  if (S.degreeV === 1 && S.controlPoints[0]?.length === 2) {
    const base: Curve = makeCurve('base', S.degreeU, S.knotsU, S.controlPoints.map(r => r[0]), S.weights.map(w => w[0]));
    const circle = circleOf(base);
    const axis = sub(S.controlPoints[0][1] as P3, S.controlPoints[0][0] as P3);
    // An extrusion only when every row moves by the same vector (a loft between circles is not one).
    const translate = S.controlPoints.every((r, i) => dist(sub(r[1] as P3, r[0] as P3), axis) <= tol && S.weights[i][0] === S.weights[i][1]);
    if (circle && len(axis) > 0 && translate) {
      const { a, e1, e2 } = canonicalFrame(axis), cplane = unit(triCross(circle.c, base.controlPoints[0] as P3, base.controlPoints[2] as P3));
      // A circle swept along its axis is a cylinder; any other sweep (a cone, an oblique extrusion) is general.
      if (Math.abs(Math.abs(dot(cplane, a)) - 1) > 1e-9) return nurbsOf(S, sign as 1 | -1);
      const [u0, u1] = surfaceDomain(S).u, [v0, v1] = surfaceDomain(S).v;
      const centre = evaluateSurface(S, (u0 + u1) / 2, (v0 + v1) / 2), du = 1e-6 * (u1 - u0), dv = 1e-6 * (v1 - v0);
      const nParam = unit(triCross(centre, evaluateSurface(S, (u0 + u1) / 2 + du, (v0 + v1) / 2), evaluateSurface(S, (u0 + u1) / 2, (v0 + v1) / 2 + dv)));
      const outward = scale(nParam, sign);
      const d = sub(centre, circle.c), radial = unit(reject3(d, a));
      return { kind: 'cylinder', c: circle.c, a, e1, e2, r: circle.r, s: dot(outward, radial) > 0 ? 1 : -1, ref: Math.atan2(dot(d, e2), dot(d, e1)) };
    }
  }
  if (promotePlanarNurbs) {
    const plane = planarNurbsOf(S, sign as 1 | -1, tol);
    if (plane) return plane;
  }
  return nurbsOf(S, sign as 1 | -1);
}

/**
 * The analytic form of a B-rep face's surface: a plane (point and outward normal), a circular
 * cylinder (axis point, unit axis, radius; `out` +1 when the outward normal points away from the axis),
 * or `other` for any other surface.
 */
export type FaceGeometry = { readonly kind: 'plane'; readonly o: P3; readonly n: P3 } | { readonly kind: 'cylinder'; readonly c: P3; readonly a: P3; readonly r: number; readonly out: 1 | -1 } | { readonly kind: 'other' };
export function readFaceGeometry(face: BrepFace, scaleMM = 1): FaceGeometry {
  if (face.analytic && analyticConsistentWithFace(face, linearToleranceMM(scaleMM) * 10)) {
    const d = face.analytic;
    if (d.kind === 'plane') return { kind: 'plane', o: d.origin, n: unit(d.normal) };
    if (d.kind === 'cylinder') return { kind: 'cylinder', c: d.origin, a: canonicalFrame(d.axis).a, r: d.radius, out: d.outward };
    return { kind: 'other' };
  }
  // (A facet face: a plane when the whole region is flat — sketches, mates, glue and sections keep working on a
  // flat mesh face — else other. Never thrown on.)
  if (face.surface.kind === 'facets') {
    const plane = facetPlane(face.surface); if (!plane) return { kind: 'other' };
    const s = senseSign(face.sense);
    return { kind: 'plane', o: plane.origin, n: [plane.normal[0] * s, plane.normal[1] * s, plane.normal[2] * s] };
  }
  const s = surfaceOf(face, linearToleranceMM(scaleMM) * 10, true);
  if (s.kind === 'plane') return { kind: 'plane', o: s.o, n: s.n };
  if (s.kind === 'cylinder') return { kind: 'cylinder', c: s.c, a: s.a, r: s.r, out: s.s };
  return { kind: 'other' };
}
