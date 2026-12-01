// Surface–surface intersection by marching (brep-core step 9). Two parametric patches over boxes in
// their own 2D coordinates; seeds from intersecting triangles of coarse grids of both, each seed
// refined onto both surfaces and traced both ways along n₁ × n₂ (predictor step, corrector: Newton on
// the two surfaces and the plane normal to the curve through the predicted point) until it leaves a
// box or closes on itself. The result is a list of point chains (with tangents) on both surfaces.
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { Bvh3, SpatialHash3 } from '../core/bvh.js';
import type { Point } from '../types.js';
import { KernelError } from '../core/barocss-error.js';

type XY = [number, number];
export interface Patch {
  readonly at: (p: XY) => Point;
  readonly box: readonly [XY, XY];
}
/** Internal extension for callers providing analytic point + first partial derivatives into out[0..8]. */
type PatchWithD1 = Patch & { readonly d1?: (p: XY, out: Float64Array | number[]) => boolean };
export interface IntersectionChain {
  readonly points: readonly Point[]; readonly tangents: readonly Point[]; readonly closed: boolean;
  /** Each point's coordinates on the two patches. */
  readonly uvA: readonly XY[]; readonly uvB: readonly XY[];
  /** Points the march went through where the surfaces touch (n₁ × n₂ turned its sign, D238): the curve crosses itself there. */
  readonly touches?: readonly Point[];
}
export class SurfaceIntersectionError extends KernelError { constructor(detail: string) { super('Surface intersection: ' + detail, { code: 'SURFACE_INTERSECTION' }); this.name = 'SurfaceIntersectionError'; } }

const _uv: XY = [0, 0];
const _projD = new Float64Array(9);
const _da = new Float64Array(9), _db = new Float64Array(9), _normD = new Float64Array(9);
const _r0 = new Float64Array(5), _r1 = new Float64Array(5), _r2 = new Float64Array(5), _r3 = new Float64Array(5);
const _rows = [_r0, _r1, _r2, _r3];
const _jj0 = new Float64Array(4), _jj1 = new Float64Array(4), _jj2 = new Float64Array(4), _jj3 = new Float64Array(4);
const _JJ = [_jj0, _jj1, _jj2, _jj3];
const _rhs = new Float64Array(4), _sol = new Float64Array(4);

function derivativesInto(P: Patch, u: number, v: number, out: Float64Array): void {
  const d1 = (P as PatchWithD1).d1;
  if (d1) {
    _uv[0] = u; _uv[1] = v;
    if (d1(_uv, out)) return;
  }
  const b0 = P.box[0], b1 = P.box[1];
  const hu = 1e-6 * (b1[0] - b0[0] || 1), hv = 1e-6 * (b1[1] - b0[1] || 1);
  // Evaluate (u+hu,v), (u-hu,v), (u,v), (u,v+hv), (u,v-hv) so surfaceEvaluator's lastU/lastV basis cache
  // hits on 4 of the 5 calls (6 basis evaluations instead of 8, bit-identical).
  _uv[0] = u + hu; _uv[1] = v; const a = P.at(_uv);
  _uv[0] = u - hu; const b = P.at(_uv);
  _uv[0] = u; const x = P.at(_uv);
  _uv[1] = v + hv; const c = P.at(_uv);
  _uv[1] = v - hv; const d = P.at(_uv);
  const inv2hu = 1 / (2 * hu), inv2hv = 1 / (2 * hv);
  out[0] = x[0]; out[1] = x[1]; out[2] = x[2];
  out[3] = (a[0] - b[0]) * inv2hu; out[4] = (a[1] - b[1]) * inv2hu; out[5] = (a[2] - b[2]) * inv2hu;
  out[6] = (c[0] - d[0]) * inv2hv; out[7] = (c[1] - d[1]) * inv2hv; out[8] = (c[2] - d[2]) * inv2hv;
}
const inside = (P: Patch, p: XY, slack = 0) => p[0] >= P.box[0][0] - slack && p[0] <= P.box[1][0] + slack && p[1] >= P.box[0][1] - slack && p[1] <= P.box[1][1] + slack;
/** Within a hundredth of each side's length of the patch's box. */
const nearBox = (P: Patch, p: XY) => { const [[u0, v0], [u1, v1]] = P.box, su = 0.01 * (u1 - u0), sv = 0.01 * (v1 - v0); return p[0] >= u0 - su && p[0] <= u1 + su && p[1] >= v0 - sv && p[1] <= v1 + sv; };
/** Nearest point of a patch to x by Newton (from a start), unclamped (callers test the box). */
function project(P: Patch, x: Point, start: XY): XY {
  let pu = start[0], pv = start[1];
  const x0 = x[0], x1 = x[1], x2 = x[2];
  for (let it = 0; it < 30; it++) {
    derivativesInto(P, pu, pv, _projD);
    const rx = x0 - _projD[0], ry = x1 - _projD[1], rz = x2 - _projD[2];
    const dux = _projD[3], duy = _projD[4], duz = _projD[5];
    const dvx = _projD[6], dvy = _projD[7], dvz = _projD[8];
    const g11 = dux * dux + duy * duy + duz * duz;
    const g12 = dux * dvx + duy * dvy + duz * dvz;
    const g22 = dvx * dvx + dvy * dvy + dvz * dvz;
    const r1 = rx * dux + ry * duy + rz * duz;
    const r2 = rx * dvx + ry * dvy + rz * dvz;
    const det = g11 * g22 - g12 * g12;
    if (!(Math.abs(det) > 1e-300)) break;
    const a = (r1 * g22 - r2 * g12) / det, b = (g11 * r2 - g12 * r1) / det;
    pu += a; pv += b;
    if (Math.abs(a) + Math.abs(b) < 1e-15 * (1 + Math.abs(pu) + Math.abs(pv))) break;
  }
  return [pu, pv];
}
/**
 * A point on both surfaces near x (and, with a plane, on it): Newton on F = PA(a) − PB(b) (3 rows) plus
 * the plane row, solved by least squares over the 4 parameters.
 */
function onBoth(A: Patch, B: Patch, pa: XY, pb: XY, plane?: { o: Point; n: Point }): { pa: XY; pb: XY; x: Point } | null {
  const m = plane ? 4 : 3;
  let pa0 = pa[0], pa1 = pa[1], pb0 = pb[0], pb1 = pb[1];
  for (let it = 0; it < 40; it++) {
    derivativesInto(A, pa0, pa1, _da);
    derivativesInto(B, pb0, pb1, _db);
    const fx = _da[0] - _db[0], fy = _da[1] - _db[1], fz = _da[2] - _db[2];
    // Rows: F (3) and optionally n·(PA − o) (1); columns: a0, a1, b0, b1.
    _r0[0] = _da[3]; _r0[1] = _da[6]; _r0[2] = -_db[3]; _r0[3] = -_db[6]; _r0[4] = -fx;
    _r1[0] = _da[4]; _r1[1] = _da[7]; _r1[2] = -_db[4]; _r1[3] = -_db[7]; _r1[4] = -fy;
    _r2[0] = _da[5]; _r2[1] = _da[8]; _r2[2] = -_db[5]; _r2[3] = -_db[8]; _r2[4] = -fz;
    if (plane) {
      const pn = plane.n, po = plane.o;
      _r3[0] = pn[0] * _da[3] + pn[1] * _da[4] + pn[2] * _da[5];
      _r3[1] = pn[0] * _da[6] + pn[1] * _da[7] + pn[2] * _da[8];
      _r3[2] = 0; _r3[3] = 0;
      _r3[4] = -(pn[0] * (_da[0] - po[0]) + pn[1] * (_da[1] - po[1]) + pn[2] * (_da[2] - po[2]));
    }
    // Minimum-norm least squares: solve (J Jᵀ) y = rhs, step = Jᵀ y.
    for (let i = 0; i < m; i++) {
      const r = _rows[i], row = _JJ[i];
      for (let k = 0; k < m; k++) { const q = _rows[k]; row[k] = r[0] * q[0] + r[1] * q[1] + r[2] * q[2] + r[3] * q[3]; }
      _rhs[i] = r[4];
    }
    if (!solveInto(_JJ, _rhs, _sol, m)) return null;
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
    for (let i = 0; i < m; i++) { const ri = _rows[i], yi = _sol[i]; s0 += ri[0] * yi; s1 += ri[1] * yi; s2 += ri[2] * yi; s3 += ri[3] * yi; }
    pa0 += s0; pa1 += s1; pb0 += s2; pb1 += s3;
    if (Math.abs(s0) + Math.abs(s1) + Math.abs(s2) + Math.abs(s3) < 1e-14 * (1 + Math.abs(pa0) + Math.abs(pa1) + Math.abs(pb0) + Math.abs(pb1))) break;
  }
  const paRes: XY = [pa0, pa1], pbRes: XY = [pb0, pb1];
  const xa = A.at(paRes), xb = B.at(pbRes);
  return { pa: paRes, pb: pbRes, x: [(xa[0] + xb[0]) * 0.5, (xa[1] + xb[1]) * 0.5, (xa[2] + xb[2]) * 0.5] };
}
function solveInto(M: Float64Array[], b: Float64Array, x: Float64Array, n: number): boolean {
  for (let c = 0; c < n; c++) {
    let piv = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-300) return false;
    if (piv !== c) {
      const tmp = M[c]; M[c] = M[piv]; M[piv] = tmp;
      const tb = b[c]; b[c] = b[piv]; b[piv] = tb;
    }
    const mc = M[c], mcc = mc[c], bc = b[c];
    for (let r = c + 1; r < n; r++) {
      const mr = M[r], f = mr[c] / mcc;
      for (let k = c; k < n; k++) mr[k] -= f * mc[k];
      b[r] -= f * bc;
    }
  }
  for (let r = n - 1; r >= 0; r--) {
    const mr = M[r];
    let s = b[r];
    for (let k = r + 1; k < n; k++) s -= mr[k] * x[k];
    x[r] = s / mr[r];
  }
  return true;
}
function normalOf(P: Patch, p: XY): Point {
  const u = p[0], v = p[1];
  let dux: number, duy: number, duz: number, dvx: number, dvy: number, dvz: number;
  const d1 = (P as PatchWithD1).d1;
  if (d1 && d1(p, _normD)) {
    dux = _normD[3]; duy = _normD[4]; duz = _normD[5];
    dvx = _normD[6]; dvy = _normD[7]; dvz = _normD[8];
  } else {
    const b0 = P.box[0], b1 = P.box[1];
    const hu = 1e-6 * (b1[0] - b0[0] || 1), hv = 1e-6 * (b1[1] - b0[1] || 1);
    _uv[0] = u + hu; _uv[1] = v; const a = P.at(_uv);
    _uv[0] = u - hu; const b = P.at(_uv);
    _uv[0] = u; _uv[1] = v + hv; const c = P.at(_uv);
    _uv[1] = v - hv; const d = P.at(_uv);
    const inv2hu = 1 / (2 * hu), inv2hv = 1 / (2 * hv);
    dux = (a[0] - b[0]) * inv2hu; duy = (a[1] - b[1]) * inv2hu; duz = (a[2] - b[2]) * inv2hu;
    dvx = (c[0] - d[0]) * inv2hv; dvy = (c[1] - d[1]) * inv2hv; dvz = (c[2] - d[2]) * inv2hv;
  }
  const nx = duy * dvz - duz * dvy, ny = duz * dvx - dux * dvz, nz = dux * dvy - duy * dvx;
  const l = Math.hypot(nx, ny, nz) || 1;
  return [nx / l, ny / l, nz / l];
}

/** Segment–triangle crossing points of two triangles (Möller-style: each triangle's edges against the other). */
function edgeTriCrossing(
  px: number, py: number, pz: number, qx: number, qy: number, qz: number,
  t0x: number, t0y: number, t0z: number,
  t1x: number, t1y: number, t1z: number,
  t2x: number, t2y: number, t2z: number,
  out: Point[],
): void {
  const e1x = t1x - t0x, e1y = t1y - t0y, e1z = t1z - t0z;
  const e2x = t2x - t0x, e2y = t2y - t0y, e2z = t2z - t0z;
  const dx = qx - px, dy = qy - py, dz = qz - pz;
  const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x;
  const a = e1x * hx + e1y * hy + e1z * hz;
  if (Math.abs(a) < 1e-300) return;
  const f = 1 / a;
  const sx = px - t0x, sy = py - t0y, sz = pz - t0z;
  const u = f * (sx * hx + sy * hy + sz * hz);
  if (u < 0 || u > 1) return;
  const qqx = sy * e1z - sz * e1y, qqy = sz * e1x - sx * e1z, qqz = sx * e1y - sy * e1x;
  const v = f * (dx * qqx + dy * qqy + dz * qqz);
  if (v < 0 || u + v > 1) return;
  const w = f * (e2x * qqx + e2y * qqy + e2z * qqz);
  if (w < 0 || w > 1) return;
  out.push([px + dx * w, py + dy * w, pz + dz * w]);
}
function triangleCrossings(t1: Point[], t2: Point[], out: Point[]): void {
  out.length = 0;
  const a0 = t1[0], a1 = t1[1], a2 = t1[2];
  const b0 = t2[0], b1 = t2[1], b2 = t2[2];
  const a0x = a0[0], a0y = a0[1], a0z = a0[2], a1x = a1[0], a1y = a1[1], a1z = a1[2], a2x = a2[0], a2y = a2[1], a2z = a2[2];
  const b0x = b0[0], b0y = b0[1], b0z = b0[2], b1x = b1[0], b1y = b1[1], b1z = b1[2], b2x = b2[0], b2y = b2[1], b2z = b2[2];
  edgeTriCrossing(a0x, a0y, a0z, a1x, a1y, a1z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z, out);
  edgeTriCrossing(b0x, b0y, b0z, b1x, b1y, b1z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, out);
  edgeTriCrossing(a1x, a1y, a1z, a2x, a2y, a2z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z, out);
  edgeTriCrossing(b1x, b1y, b1z, b2x, b2y, b2z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, out);
  edgeTriCrossing(a2x, a2y, a2z, a0x, a0y, a0z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z, out);
  edgeTriCrossing(b2x, b2y, b2z, b0x, b0y, b0z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, out);
}

/** All intersection chains of two patches within their boxes. `step` is the marching step in mm. */
interface GridTriangle { readonly pts: Point[]; readonly uv: XY[]; readonly min: Point; readonly max: Point }
/** Flat (n+1)x(n+1) patch evaluation grid: 5 doubles per sample [u, v, x, y, z] + AABB + extent from (0,0). */
interface FlatPatchGrid {
  readonly data: Float64Array;
  readonly min: Point;
  readonly max: Point;
  readonly extent: number;
}
const patchGridCache = new WeakMap<Patch, { n: number; u0: number; v0: number; u1: number; v1: number; grid: FlatPatchGrid }>();
/** A grid's triangles overlapping the partner box [ox0,oy0,oz0]..[ox1,oy1,oz1], allocated only when they overlap. */
function gridTrianglesInBox(
  data: Float64Array, n: number,
  ox0: number, oy0: number, oz0: number, ox1: number, oy1: number, oz1: number,
): GridTriangle[] {
  const out: GridTriangle[] = [];
  const stride = (n + 1) * 5;
  const pushIf = (o0: number, o1: number, o2: number) => {
    const ax = data[o0 + 2], ay = data[o0 + 3], az = data[o0 + 4];
    const bx = data[o1 + 2], by = data[o1 + 3], bz = data[o1 + 4];
    const cx = data[o2 + 2], cy = data[o2 + 3], cz = data[o2 + 4];
    const minX = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
    if (minX > ox1) return;
    const maxX = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
    if (maxX < ox0) return;
    const minY = ay < by ? (ay < cy ? ay : cy) : (by < cy ? by : cy);
    if (minY > oy1) return;
    const maxY = ay > by ? (ay > cy ? ay : cy) : (by > cy ? by : cy);
    if (maxY < oy0) return;
    const minZ = az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz);
    if (minZ > oz1) return;
    const maxZ = az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz);
    if (maxZ < oz0) return;
    out.push({
      pts: [[ax, ay, az], [bx, by, bz], [cx, cy, cz]],
      uv: [[data[o0], data[o0 + 1]], [data[o1], data[o1 + 1]], [data[o2], data[o2 + 1]]],
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    });
  };
  for (let i = 0; i < n; i++) {
    const row0 = i * stride, row1 = row0 + stride;
    for (let j = 0; j < n; j++) {
      const c00 = row0 + j * 5, c10 = row1 + j * 5, c11 = c10 + 5, c01 = c00 + 5;
      pushIf(c00, c10, c11);
      pushIf(c00, c11, c01);
    }
  }
  return out;
}
const boxesMeet = (t: { min: Point; max: Point }, b: { min: Point; max: Point }, tol: number) =>
  t.max[0] >= b.min[0] - tol && t.min[0] <= b.max[0] + tol && t.max[1] >= b.min[1] - tol && t.min[1] <= b.max[1] + tol && t.max[2] >= b.min[2] - tol && t.min[2] <= b.max[2] + tol;

export function intersectPatches(A: Patch, B: Patch, options: {
  readonly step: number; readonly tolerance: number; readonly grid?: number;
  /** Seeds to leave out (points of an intersection the caller already has). */
  readonly skip?: (x: Point) => boolean;
  /** Whether x lies within r of that intersection: facet crossings that close are not refined at all. */
  readonly skipNear?: (x: Point, r: number) => boolean;
  /** At most this many marching steps in all (default 200 000), so a degenerate pair fails, not hangs. */
  readonly budget?: number;
  /**
   * Points known to be on the intersection (where a curve found on a neighbouring patch crosses into
   * these): traced first, so a short piece by a patch's edge is not missed between grid seeds.
   */
  readonly seeds?: readonly Point[];
}): IntersectionChain[] {
  const n = options.grid ?? 24, h = options.step, tol = options.tolerance;
  if (!Number.isFinite(h) || !(h > 0)) throw new SurfaceIntersectionError('step must be a finite positive number');
  if (!Number.isFinite(tol) || !(tol >= 0)) throw new SurfaceIntersectionError('tolerance must be a finite nonnegative number');
  if (!Number.isFinite(n) || !Number.isInteger(n) || !(n > 0)) throw new SurfaceIntersectionError('grid must be a finite positive integer');
  // A chain point and both parameter tracks must describe the same finite intersection.
  const withinTolerance = (r: NonNullable<ReturnType<typeof onBoth>>): boolean => {
    if (!Number.isFinite(r.pa[0]) || !Number.isFinite(r.pa[1]) || !Number.isFinite(r.pb[0]) || !Number.isFinite(r.pb[1])
      || !Number.isFinite(r.x[0]) || !Number.isFinite(r.x[1]) || !Number.isFinite(r.x[2])) return false;
    const a = A.at(r.pa), b = B.at(r.pb);
    const a0 = a[0], a1 = a[1], a2 = a[2], b0 = b[0], b1 = b[1], b2 = b[2], x0 = r.x[0], x1 = r.x[1], x2 = r.x[2];
    return Number.isFinite(a0) && Number.isFinite(a1) && Number.isFinite(a2)
      && Number.isFinite(b0) && Number.isFinite(b1) && Number.isFinite(b2)
      && Math.hypot(a0 - b0, a1 - b1, a2 - b2) <= tol
      && Math.hypot(a0 - x0, a1 - x1, a2 - x2) <= tol
      && Math.hypot(b0 - x0, b1 - x1, b2 - x2) <= tol;
  };
  let budget = options.budget ?? 200000;
  if (!Number.isFinite(budget) || !(budget >= 0)) throw new SurfaceIntersectionError('budget must be a finite nonnegative number');
  const spend = () => { if (--budget < 0) throw new SurfaceIntersectionError('too many marching steps (the surfaces touch or overlap along a curve)'); };
  type Hit = NonNullable<ReturnType<typeof onBoth>>;
  const strictlyInside = (r: Hit) => inside(A, r.pa) && inside(B, r.pb);
  // Recovery samples must satisfy the same prediction plane as well as both surfaces.
  const onPredictionPlane = (r: Hit, o: Point, n: Point) => [A.at(r.pa), B.at(r.pb), r.x].every(p => {
    const residual = dot(sub(p, o), n);
    return Number.isFinite(residual) && Math.abs(residual) <= tol;
  });
  // Narrow only a valid inside/outside bracket; a failed correction is never an outside sample.
  const boundary = (start: Hit, outside: Hit, t: Point, recovery = false): Hit => {
    if (!strictlyInside(start) || strictlyInside(outside) || !withinTolerance(start) || !withinTolerance(outside)) throw new SurfaceIntersectionError('boundary bracket has no inside starting point');
    let lo = 0, hi = 1, last = start;
    for (let it = 0; it < 40; it++) {
      spend();
      const m = (lo + hi) / 2, g = add(start.x, scale(sub(outside.x, start.x), m)), r = onBoth(A, B, project(A, g, start.pa), project(B, g, start.pb), { o: g, n: t });
      // A correction that fails is not taken as a point, inside or outside: the end is sought short of it, between the
      // last inside point and it. (Before a cone's apex or a ball's pole — on a domain's side, the normal undefined —
      // corrections fail within a few 1e-6 of it; the end lands there and D208/D269 carry the curve on to the point.)
      if (!r || !withinTolerance(r) || (recovery && !onPredictionPlane(r, g, t))) { hi = m; continue; }
      if (strictlyInside(r)) { lo = m; last = r; } else hi = m;
    }
    return last;
  };
  // An end where the surfaces touch (n₁ × n₂ next to nothing) on the side of a box the step left by: two convex rounds'
  // tools meeting in a mitre, tangent at their tops where a patch ends. Two curves cross there and the bisection's
  // corrections land on either: its end came 4e-5 short. The touch is where that side of the box, a curve on its patch,
  // comes nearest the other surface: found by golden section along the side, about the bisection's end.
  const touchOnSide = (last: Hit, outside: Hit): Hit | null => {
    for (let s = 0; s < 2; s++) {
      const P = s ? B : A, Q = s ? A : B, p = s ? last.pb : last.pa, o = s ? outside.pb : outside.pa, q0 = s ? last.pa : last.pb;
      const [[u0, v0], [u1, v1]] = P.box;
      const k = o[0] < u0 || o[0] > u1 ? 0 : o[1] < v0 || o[1] > v1 ? 1 : -1;
      if (k < 0) continue;
      const at = k === 0 ? (o[0] < u0 ? u0 : u1) : (o[1] < v0 ? v0 : v1), j = 1 - k, d = Math.abs(o[j] - p[j]);
      let a = Math.max(P.box[0][j], Math.min(p[j], o[j]) - d), b = Math.min(P.box[1][j], Math.max(p[j], o[j]) + d);
      const g = 0.5 * (Math.sqrt(5) - 1), pt = (w: number): XY => k === 0 ? [at, w] : [w, at];
      let c = b - g * (b - a), e = a + g * (b - a), xc = P.at(pt(c)), xe = P.at(pt(e));
      let fc = len(sub(xc, Q.at(project(Q, xc, q0)))), fe = len(sub(xe, Q.at(project(Q, xe, q0))));
      for (let it = 0; it < 80 && b - a > 1e-15 * (1 + Math.abs(a)); it++) {
        spend();
        if (fc < fe) { b = e; e = c; fe = fc; c = b - g * (b - a); xc = P.at(pt(c)); fc = len(sub(xc, Q.at(project(Q, xc, q0)))); }
        else { a = c; c = e; fc = fe; e = a + g * (b - a); xe = P.at(pt(e)); fe = len(sub(xe, Q.at(project(Q, xe, q0)))); }
      }
      const w = fc < fe ? c : e, pp = pt(w), x = P.at(pp), qq = project(Q, x, q0);
      const r: Hit = s ? { pa: qq, pb: pp, x: scale(add(Q.at(qq), x), 0.5) } : { pa: pp, pb: qq, x: scale(add(x, Q.at(qq)), 0.5) };
      if (withinTolerance(r) && inside(Q, qq, 1e-9) && len(sub(r.x, last.x)) <= len(sub(outside.x, last.x))) return r;
    }
    return null;
  };

  for (const P of [A, B]) {
    const [[u0, v0], [u1, v1]] = P.box;
    if (![u0, v0, u1, v1].every(Number.isFinite) || u0 > u1 || v0 > v1) {
      throw new SurfaceIntersectionError('patch domains must have finite ordered bounds');
    }
  }
  const gridOf = (P: Patch): FlatPatchGrid => {
    const [[u0, v0], [u1, v1]] = P.box;
    const hit = patchGridCache.get(P);
    if (hit && hit.n === n && hit.u0 === u0 && hit.v0 === v0 && hit.u1 === u1 && hit.v1 === v1) return hit.grid;
    const du = u1 - u0, dv = v1 - v0, count = (n + 1) * (n + 1);
    const data = new Float64Array(count * 5);
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    let o0x = 0, o0y = 0, o0z = 0, ext = 0, off = 0;
    for (let i = 0; i <= n; i++) {
      const pu = u0 + du * i / n;
      for (let j = 0; j <= n; j++) {
        const pv = v0 + dv * j / n;
        if (!(Number.isFinite(pu) && Number.isFinite(pv))) throw new SurfaceIntersectionError('grid parameters must be finite');
        _uv[0] = pu; _uv[1] = pv;
        const x = P.at(_uv);
        if (!x || x.length !== 3 || !Number.isFinite(x[0]) || !Number.isFinite(x[1]) || !Number.isFinite(x[2])) {
          throw new SurfaceIntersectionError('patch grid evaluation must return a finite 3D point');
        }
        const px = x[0], py = x[1], pz = x[2];
        data[off] = pu; data[off + 1] = pv; data[off + 2] = px; data[off + 3] = py; data[off + 4] = pz;
        if (off === 0) { o0x = px; o0y = py; o0z = pz; }
        else {
          const d = Math.hypot(px - o0x, py - o0y, pz - o0z);
          if (d > ext) ext = d;
        }
        if (px < x0) x0 = px; if (px > x1) x1 = px;
        if (py < y0) y0 = py; if (py > y1) y1 = py;
        if (pz < z0) z0 = pz; if (pz > z1) z1 = pz;
        off += 5;
      }
    }
    const grid: FlatPatchGrid = { data, min: [x0, y0, z0], max: [x1, y1, z1], extent: ext };
    patchGridCache.set(P, { n, u0, v0, u1, v1, grid });
    return grid;
  };
  const GA = gridOf(A), GB = gridOf(B);
  // No chain is longer than a few times both patches' size.
  const maxSteps = Math.min(20000, Math.ceil(8 * (GA.extent + GB.extent) / h) + 100);
  const bA = GA, bB = GB;
  // Facet crossings, refined onto both surfaces only when reached (most lie on a chain traced by then).
  const raw: { x: Point; ua: XY; ub: XY }[] = [];
  if (boxesMeet(bA, bB, tol)) {
    const TA = gridTrianglesInBox(GA.data, n, bB.min[0] - tol, bB.min[1] - tol, bB.min[2] - tol, bB.max[0] + tol, bB.max[1] + tol, bB.max[2] + tol);
    const TB = gridTrianglesInBox(GB.data, n, bA.min[0] - tol, bA.min[1] - tol, bA.min[2] - tol, bA.max[0] + tol, bA.max[1] + tol, bA.max[2] + tol);
    if (TA.length && TB.length) {
      // Sweep-and-prune along TB's widest axis with prefix-max pruning; sort matched indices back into
      // original TB order so raw seeds are emitted in the exact same order (bit-identical).
      const sx = bB.max[0] - bB.min[0], sy = bB.max[1] - bB.min[1], sz = bB.max[2] - bB.min[2];
      const axis = sx >= sy && sx >= sz ? 0 : sy >= sz ? 1 : 2;
      const order = new Int32Array(TB.length);
      for (let j = 0; j < TB.length; j++) order[j] = j;
      order.sort((i, j) => TB[i].min[axis] - TB[j].min[axis]);
      const tbMinA = new Float64Array(TB.length), tbMaxA = new Float64Array(TB.length), tbPrefixMax = new Float64Array(TB.length);
      let runMax = -Infinity;
      for (let k = 0; k < TB.length; k++) {
        const t = TB[order[k]];
        tbMinA[k] = t.min[axis];
        const mx = t.max[axis];
        tbMaxA[k] = mx;
        if (mx > runMax) runMax = mx;
        tbPrefixMax[k] = runMax;
      }
      const hits: number[] = [];
      const crossingsBuf: Point[] = [];
      for (let ia = 0; ia < TA.length; ia++) {
        const a = TA[ia];
        const aMin0 = a.min[0] - tol, aMax0 = a.max[0] + tol;
        const aMin1 = a.min[1] - tol, aMax1 = a.max[1] + tol;
        const aMin2 = a.min[2] - tol, aMax2 = a.max[2] + tol;
        const loLim = a.min[axis] - tol, hiLim = a.max[axis] + tol;
        // Binary search upper bound: largest k with tbMinA[k] <= hiLim
        let lo = 0, hi = TB.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (tbMinA[mid] <= hiLim) lo = mid + 1; else hi = mid; }
        hits.length = 0;
        for (let k = lo - 1; k >= 0; k--) {
          if (tbPrefixMax[k] < loLim) break;
          if (tbMaxA[k] < loLim) continue;
          const orig = order[k], b = TB[orig];
          if (b.max[0] < aMin0 || b.min[0] > aMax0 || b.max[1] < aMin1 || b.min[1] > aMax1 || b.max[2] < aMin2 || b.min[2] > aMax2) continue;
          hits.push(orig);
        }
        if (!hits.length) continue;
        if (hits.length > 1) hits.sort((x, y) => x - y);
        const ap0 = a.pts[0], ap1 = a.pts[1], ap2 = a.pts[2];
        const au0 = ap1[0] - ap0[0], au1 = ap1[1] - ap0[1], au2 = ap1[2] - ap0[2];
        const av0 = ap2[0] - ap0[0], av1 = ap2[1] - ap0[1], av2 = ap2[2] - ap0[2];
        const nax = au1 * av2 - au2 * av1, nay = au2 * av0 - au0 * av2, naz = au0 * av1 - au1 * av0;
        const naLen = Math.hypot(nax, nay, naz);
        for (let hIdx = 0; hIdx < hits.length; hIdx++) {
          const b = TB[hits[hIdx]];
          // Facets nearly parallel are a tangency or one surface twice: no curve to trace there.
          const bp0 = b.pts[0], bp1 = b.pts[1], bp2 = b.pts[2];
          const bu0 = bp1[0] - bp0[0], bu1 = bp1[1] - bp0[1], bu2 = bp1[2] - bp0[2];
          const bv0 = bp2[0] - bp0[0], bv1 = bp2[1] - bp0[1], bv2 = bp2[2] - bp0[2];
          const nbx = bu1 * bv2 - bu2 * bv1, nby = bu2 * bv0 - bu0 * bv2, nbz = bu0 * bv1 - bu1 * bv0;
          const nbLen = Math.hypot(nbx, nby, nbz);
          if (Math.hypot(nay * nbz - naz * nby, naz * nbx - nax * nbz, nax * nby - nay * nbx) <= 1e-4 * naLen * nbLen) continue;
          triangleCrossings(a.pts, b.pts, crossingsBuf);
          for (let ci = 0; ci < crossingsBuf.length; ci++) raw.push({ x: crossingsBuf[ci], ua: a.uv[0], ub: b.uv[0] });
        }
      }
    }
  }
  const chains: IntersectionChain[] = [];
  const chainBvhs: Bvh3[] = [];
  const addChain = (c: IntersectionChain): void => {
    chains.push(c);
    const pts = c.points, count = pts.length;
    const boxes = new Float64Array(count * 6);
    for (let i = 0; i < count; i++) {
      const p = pts[i], q = pts[i + 1], o = i * 6;
      if (q) {
        boxes[o] = p[0] < q[0] ? p[0] : q[0];
        boxes[o + 1] = p[1] < q[1] ? p[1] : q[1];
        boxes[o + 2] = p[2] < q[2] ? p[2] : q[2];
        boxes[o + 3] = p[0] > q[0] ? p[0] : q[0];
        boxes[o + 4] = p[1] > q[1] ? p[1] : q[1];
        boxes[o + 5] = p[2] > q[2] ? p[2] : q[2];
      } else {
        boxes[o] = boxes[o + 3] = p[0];
        boxes[o + 1] = boxes[o + 4] = p[1];
        boxes[o + 2] = boxes[o + 5] = p[2];
      }
    }
    chainBvhs.push(Bvh3.fromBoxes(boxes, count));
  };
  const near = (x: Point, r: number): boolean => {
    const r2 = 2 * r, xx = x[0], xy = x[1], xz = x[2];
    for (let ci = 0; ci < chains.length; ci++) {
      const pts = chains[ci].points;
      if (chainBvhs[ci].queryPointAny(xx, xy, xz, r2, i => {
        const p = pts[i];
        const px = p[0], py = p[1], pz = p[2];
        if (Math.hypot(px - xx, py - xy, pz - xz) <= r2) return true;
        const q = pts[i + 1];
        if (!q) return false;
        const dx = q[0] - px, dy = q[1] - py, dz = q[2] - pz;
        const dd = dx * dx + dy * dy + dz * dz;
        const t = dd > 0 ? Math.max(0, Math.min(1, ((xx - px) * dx + (xy - py) * dy + (xz - pz) * dz) / dd)) : 0;
        return Math.hypot(px + dx * t - xx, py + dy * t - xy, pz + dz * t - xz) <= r;
      })) return true;
    }
    return false;
  };
  const covered = (x: Point) => near(x, h);
  // Given points first: each from the nearest grid point of either patch.
  const nearest = (G: FlatPatchGrid, x: Point): XY => {
    const data = G.data, xx = x[0], xy = x[1], xz = x[2];
    let bestOff = 0, bestD2 = Infinity;
    for (let off = 0; off < data.length; off += 5) {
      const dx = data[off + 2] - xx, dy = data[off + 3] - xy, dz = data[off + 4] - xz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestD2) { bestD2 = d2; bestOff = off; }
    }
    return [data[bestOff], data[bestOff + 1]];
  };
  function* seeds() {
    for (const x of options.seeds ?? []) {
      const s = onBoth(A, B, project(A, x, nearest(GA, x)), project(B, x, nearest(GB, x)));
      if (s && withinTolerance(s) && len(sub(s.x, x)) <= 100 * tol && inside(A, s.pa, 1e-9) && inside(B, s.pb, 1e-9)) yield s;
    }
    for (const c of raw) {
      // A crossing well within a traced chain's reach refines onto that chain: skipped unrefined.
      if (near(c.x, h / 2) || options.skipNear?.(c.x, h / 2)) continue;
      const s = onBoth(A, B, project(A, c.x, c.ua), project(B, c.x, c.ub));
      if (s && withinTolerance(s) && inside(A, s.pa, 1e-9) && inside(B, s.pb, 1e-9)) yield s;
    }
  }
  for (const initial of seeds()) {
    if (covered(initial.x) || options.skip?.(initial.x)) continue;
    let seed = initial;
    // Tangent contact (normals within about 0.006°, above the differencing noise at a domain edge): not traced.
    if (len(cross(normalOf(A, seed.pa), normalOf(B, seed.pb))) < 1e-4) continue;
    if (!strictlyInside(seed)) {
      // Seeds alone admit the existing 1e-9 UV slack. Marching needs a strict inside start:
      // recover the actual boundary from a corrected inside point, rather than clamping UV or dropping the seed.
      const tangent = unit(cross(normalOf(A, seed.pa), normalOf(B, seed.pb)));
      let recovered: Hit | null = null, passesBy = true;
      for (const sign of [1, -1]) {
        const t = scale(tangent, sign);
        for (let tries = 0, step = h; tries < 6; tries++, step /= 2) {
          spend();
          const guess = add(seed.x, scale(t, step)), r = onBoth(A, B, project(A, guess, seed.pa), project(B, guess, seed.pb), { o: guess, n: t });
          const onCurve = !!r && withinTolerance(r) && onPredictionPlane(r, guess, t) && len(sub(r.x, guess)) < step && dot(sub(r.x, seed.x), t) > 0;
          if (onCurve && strictlyInside(r)) { recovered = boundary(r, seed, t, true); break; }
          if (!onCurve) passesBy = false;
        }
        if (recovered) break;
      }
      // Every step both ways, down to 1/32 of one, corrected onto the curve and outside a box: the curve crosses the boxes
      // at the seed alone (through a corner of a domain, a fillet's wall at a boss's upright edge) and has no piece here.
      // (A correction that failed is no evidence of that: refused as before.)
      if (!recovered && passesBy) continue;
      if (!recovered) throw new SurfaceIntersectionError('boundary bracket has no inside starting point');
      seed = recovered;
      if (covered(seed.x) || options.skip?.(seed.x)) continue;
    }
    const march = (dir: 1 | -1) => {
      const pts: Point[] = [seed.x], tans: Point[] = [], uvA: XY[] = [seed.pa], uvB: XY[] = [seed.pb], touched: Point[] = [];
      const trail = new SpatialHash3(h);
      let indexed = 1;
      let closed = false, k = 0;
      for (; k < maxSteps; k++) {
        spend();
        const pa = uvA[uvA.length - 1], pb = uvB[uvB.length - 1], x = pts[pts.length - 1];
        const nA0 = normalOf(A, pa), nB0 = normalOf(B, pb), c = cross(nA0, nB0);
        // The surfaces turn tangent: the curve ends here (its direction is undefined).
        if (len(c) < 1e-4) break;
        // (Along the march's own direction: through a point where the surfaces touch — a cylinder inside a ball, tangent
        // to it where their curve crosses itself — n₁ × n₂ passes through zero and turns its sign, and the march turned
        // back there, to and fro across the point. Turned back means its step lands by the point before; round the tight
        // end of a slender loop — a spring's ground plane along its wire — the tangent turns as far between two steps and
        // goes on. L4 fuzz 110, D238.)
        let sign = dir, t = scale(unit(c), sign);
        if (pts.length > 1 && dot(t, tans[tans.length - 1]) < 0 && len(sub(add(x, scale(t, h)), pts[pts.length - 2])) < 0.5 * h) { sign = -sign as 1 | -1; t = scale(t, -1); touched.push(x); }
        tans.push(t);
        // Predictor, then corrector on both surfaces and the plane through the prediction normal to t.
        // (`taken`: the step that found the point. The loop's update halves `step` once more after it, and the tests below
        // compared with that half: a closed curve passing its start between 0.375 and 0.75 of a step away went round
        // again, traced twice. L4 fuzz 119, D236.)
        let step = h, taken = h, next: ReturnType<typeof onBoth> = null;
        for (let tries = 0; tries < 6 && !next; tries++, step /= 2) {
          const guess = add(x, scale(t, step));
          const r = onBoth(A, B, project(A, guess, pa), project(B, guess, pb), { o: guess, n: t });
          if (!r || !(len(sub(r.x, guess)) < step) || !withinTolerance(r)) continue;
          // Do not bridge a singular C0 cusp where a surface normal flips abruptly (e.g. stepping past a cone apex),
          // while allowing smooth tight bends (e.g. springs and helical gears) to march normally.
          const nA1 = normalOf(A, r.pa), nB1 = normalOf(B, r.pb);
          if (dot(nA0, nA1) < 0.5 || dot(nB0, nB1) < 0.5) {
            const rc = cross(nA1, nB1);
            if (len(rc) >= 1e-4 && Math.abs(dot(unit(rc), t)) < 0.7) continue;
          }
          next = r; taken = step;
        }
        // No step down to 1/32 corrects onto both surfaces: the chain ends at its last point, each of which is on both
        // (checked below). Its loose end is the stitch's to close or refuse (a pipe tee's fillet tool where the ball goes
        // over onto the branch's rim, R10.4b: the march from the other side meets it there).
        if (!next) break;
        // Leaving a box: cut the step at the box edge (bisection on the fraction of the step).
        if (!inside(A, next.pa) || !inside(B, next.pb)) {
          let last = boundary({ pa, pb, x }, next, t), touch = false;
          if (len(cross(normalOf(A, last.pa), normalOf(B, last.pb))) < 1e-3) { const r = touchOnSide(last, next); if (r) { last = r; touch = true; } }
          // The end lies exactly on the edge: a point closer than the step tolerance replaces the last one. (At a touch the
          // normals' cross has no direction: the step's own.)
          const endTan = touch ? t : scale(unit(cross(normalOf(A, last.pa), normalOf(B, last.pb))), sign);
          if (len(sub(last.x, x)) > tol) { pts.push(last.x); uvA.push(last.pa); uvB.push(last.pb); tans.push(endTan); }
          else if (last.x !== x) { pts[pts.length - 1] = last.x; uvA[uvA.length - 1] = last.pa; uvB[uvB.length - 1] = last.pb; tans[tans.length - 1] = endTan; }
          break;
        }
        // Closing on the start.
        if (k > 3 && len(sub(next.x, pts[0])) < taken * 0.75 && dot(sub(pts[0], x), t) > 0) { closed = true; break; }
        // Running back over itself (circling a tangency): the curve ends there.
        if (k > 8) {
          while (indexed < pts.length - 8) { const pt = pts[indexed]; trail.insert(pt[0], pt[1], pt[2], indexed); indexed++; }
          const backR = taken * 0.5, nx = next.x;
          if (trail.queryRadiusAny(nx[0], nx[1], nx[2], backR, i => len(sub(nx, pts[i])) < backR)) break;
        }
        pts.push(next.x); uvA.push(next.pa); uvB.push(next.pb);
      }
      if (k === maxSteps) throw new SurfaceIntersectionError('maximum marching steps reached before completion');
      for (let i = 0; i < pts.length; i++) if (!withinTolerance({ pa: uvA[i], pb: uvB[i], x: pts[i] })) {
        throw new SurfaceIntersectionError('chain point does not satisfy the intersection tolerance');
      }
      if (tans.length < pts.length) tans.push(tans[tans.length - 1] ?? [1, 0, 0]);
      return { pts, tans, closed, uvA, uvB, touched };
    };
    const fwd = march(1);
    if (fwd.closed) { addChain({ points: fwd.pts, tangents: fwd.tans, closed: true, uvA: fwd.uvA, uvB: fwd.uvB, ...(fwd.touched.length ? { touches: fwd.touched } : {}) }); continue; }
    const back = march(-1), touches = [...back.touched, ...fwd.touched];
    const points = [...back.pts.slice(1).reverse(), ...fwd.pts], tangents = [...back.tans.slice(1).reverse().map(t => scale(t, -1)), ...fwd.tans];
    if (points.length >= 2) addChain({ points, tangents, closed: false, uvA: [...back.uvA.slice(1).reverse(), ...fwd.uvA], uvB: [...back.uvB.slice(1).reverse(), ...fwd.uvB], ...(touches.length ? { touches } : {}) });
  }
  return chains;
}

/**
 * A chain as a C¹ curve on t ∈ [0, 1] (cubic Hermite between consecutive points, by chord length).
 * With the two patches, every chain step is first subdivided in four by points corrected onto both
 * surfaces (in the plane normal to the curve), with their tangents: the interpolant then deviates
 * from the intersection by about (step / 4)⁴ κ³ / 384, far below tolerance, at no cost per evaluation.
 */
export function chainCurve(chain: IntersectionChain, on?: { readonly A: Patch; readonly B: Patch }): (t: number) => Point {
  const close = <T>(xs: readonly T[]) => chain.closed ? [...xs, xs[0]] : [...xs];
  let pts = close(chain.points), tans = close(chain.tangents);
  const hermite = (P: Point[], T: Point[], i: number, d: number, u: number): { x: Point; dx: Point } => {
    const u2 = u * u, u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = -2 * u3 + 3 * u2, h11 = u3 - u2;
    const g00 = 6 * u2 - 6 * u, g10 = 3 * u2 - 4 * u + 1, g01 = -6 * u2 + 6 * u, g11 = 3 * u2 - 2 * u;
    return { x: add(add(scale(P[i], h00), scale(T[i], h10 * d)), add(scale(P[i + 1], h01), scale(T[i + 1], h11 * d))),
      dx: add(add(scale(P[i], g00 / d), scale(T[i], g10)), add(scale(P[i + 1], g01 / d), scale(T[i + 1], g11))) };
  };
  if (on) {
    const uvA = close(chain.uvA), uvB = close(chain.uvB), P: Point[] = [pts[0]], T: Point[] = [tans[0]];
    for (let i = 0; i + 1 < pts.length; i++) {
      const d = len(sub(pts[i + 1], pts[i])) || 1;
      for (let j = 1; j < 4; j++) {
        const { x, dx } = hermite(pts, tans, i, d, j / 4), k = j < 2 ? i : i + 1, dir = unit(dx);
        const r = onBoth(on.A, on.B, project(on.A, x, uvA[k]), project(on.B, x, uvB[k]), { o: x, n: dir });
        // (Not a point Newton took off either patch: beside a ball's pole, from a hint across it, the ball's u ran to
        // −21091 and the point found lay on the surface's extension, 1.2e-5 mm off the ball. L4 fuzz 110, D235.)
        if (r && len(sub(r.x, x)) < d / 4 && nearBox(on.A, r.pa) && nearBox(on.B, r.pb)) {
          const t = unit(cross(normalOf(on.A, r.pa), normalOf(on.B, r.pb)));
          P.push(r.x); T.push(dot(t, dir) < 0 ? scale(t, -1) : t);
        }
      }
      P.push(pts[i + 1]); T.push(tans[i + 1]);
    }
    pts = P; tans = T;
  }
  const s = [0]; for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + len(sub(pts[i], pts[i - 1])));
  const L = s[s.length - 1] || 1;
  return t => {
    const target = Math.min(1, Math.max(0, t)) * L;
    let i = 0, hi = pts.length - 2; while (i < hi) { const m = (i + hi + 1) >> 1; if (s[m] <= target) i = m; else hi = m - 1; }
    const d = s[i + 1] - s[i] || 1;
    return hermite(pts, tans, i, d, (target - s[i]) / d).x;
  };
}
