// Surface–surface intersection by marching (brep-core step 9). Two parametric patches over boxes in
// their own 2D coordinates; seeds from intersecting triangles of coarse grids of both, each seed
// refined onto both surfaces and traced both ways along n₁ × n₂ (predictor step, corrector: Newton on
// the two surfaces and the plane normal to the curve through the predicted point) until it leaves a
// box or closes on itself. The result is a list of point chains (with tangents) on both surfaces.
import { add, cross, dot, len, scale, sub, unit, addScaled, dotSub, dist2, clamp, dir3, neg, midpoint3, len2, unitCross, div3, lenSq, reject3, clone3 } from '../core/vec3.js';
import { Bvh3, SpatialHash3 } from '../core/bvh.js';
import type { Point, XY } from '../types.js';
import { KernelError } from '../core/barocss-error.js';
import { throwIfCancelled } from '../core/cancel.js';
import { linearToleranceMM } from '../numeric-policy.js';
import { twoDiff, twoSum } from '../exact-proof/certified-predicates.js';
import {
  basisFuns,
  evaluateNurbs2,
  findSpan,
  interpolateCubicClamped2D,
  interpolateCubicClampedND,
  type NurbsCurve2,
} from '../nurbs/curves/nurbs-subcurve-2d.js';

export interface NurbsCurve3 {
  readonly degree: number;
  readonly knots: readonly number[];
  readonly controlPoints: readonly Point[];
  readonly weights?: readonly number[];
}
export interface SynchronizedIntersectionCertification {
  readonly maxDeviation3dA: number;
  readonly maxDeviation3dB: number;
  readonly maxDeviation: number;
  readonly tolerance: number;
  readonly certified: boolean;
  readonly sampleCount: number;
}
export interface SynchronizedIntersectionCurve {
  readonly curve3d: NurbsCurve3;
  readonly pcurveA: NurbsCurve2;
  readonly pcurveB: NurbsCurve2;
  readonly knots: readonly number[];
  readonly closed: boolean;
  readonly certification: SynchronizedIntersectionCertification;
}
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

/** Per-invocation scratch buffers pooled for zero-alloc re-entrant SSI marching (#1543). */
export interface MarchScratch {
  readonly uv: XY;
  readonly projD: Float64Array;
  readonly da: Float64Array;
  readonly db: Float64Array;
  readonly normD: Float64Array;
  readonly rows: [Float64Array, Float64Array, Float64Array, Float64Array];
  readonly JJ: [Float64Array, Float64Array, Float64Array, Float64Array];
  readonly rhs: Float64Array;
  readonly sol: Float64Array;
  readonly taBuf: FlatTriBuf;
  readonly tbBuf: FlatTriBuf;
  tbOrder: Int32Array;
  tbMinA: Float64Array;
  tbMaxA: Float64Array;
  tbPrefixMax: Float64Array;
}
function createMarchScratch(): MarchScratch {
  return {
    uv: [0, 0],
    projD: new Float64Array(9),
    da: new Float64Array(9),
    db: new Float64Array(9),
    normD: new Float64Array(9),
    rows: [new Float64Array(5), new Float64Array(5), new Float64Array(5), new Float64Array(5)],
    JJ: [new Float64Array(4), new Float64Array(4), new Float64Array(4), new Float64Array(4)],
    rhs: new Float64Array(4),
    sol: new Float64Array(4),
    taBuf: { offs: new Int32Array(24 * 24 * 2 * 3), boxes: new Float64Array(24 * 24 * 2 * 6), cap: 24 * 24 * 2 },
    tbBuf: { offs: new Int32Array(24 * 24 * 2 * 3), boxes: new Float64Array(24 * 24 * 2 * 6), cap: 24 * 24 * 2 },
    tbOrder: new Int32Array(24 * 24 * 2),
    tbMinA: new Float64Array(24 * 24 * 2),
    tbMaxA: new Float64Array(24 * 24 * 2),
    tbPrefixMax: new Float64Array(24 * 24 * 2),
  };
}
const _marchScratchPool: MarchScratch[] = [];
export function acquireMarchScratch(): MarchScratch {
  return _marchScratchPool.pop() ?? createMarchScratch();
}
export function releaseMarchScratch(scratch: MarchScratch): void {
  if (_marchScratchPool.length < 16) _marchScratchPool.push(scratch);
}

function derivativesInto(P: Patch, u: number, v: number, out: Float64Array, s: MarchScratch): void {
  const uv = s.uv;
  const d1 = (P as PatchWithD1).d1;
  if (d1) {
    uv[0] = u; uv[1] = v;
    if (d1(uv, out)) return;
  }
  const b0 = P.box[0], b1 = P.box[1];
  const hu = 1e-6 * (b1[0] - b0[0] || 1), hv = 1e-6 * (b1[1] - b0[1] || 1);
  // Evaluate (u+hu,v), (u-hu,v), (u,v), (u,v+hv), (u,v-hv) so surfaceEvaluator's lastU/lastV basis cache
  // hits on 4 of the 5 calls (6 basis evaluations instead of 8, bit-identical).
  uv[0] = u + hu; uv[1] = v; const a = P.at(uv);
  uv[0] = u - hu; uv[1] = v; const b = P.at(uv);
  uv[0] = u; uv[1] = v; const x = P.at(uv);
  uv[0] = u; uv[1] = v + hv; const c = P.at(uv);
  uv[0] = u; uv[1] = v - hv; const d = P.at(uv);
  const inv2hu = 1 / (2 * hu), inv2hv = 1 / (2 * hv);
  out[0] = x[0]; out[1] = x[1]; out[2] = x[2];
  out[3] = (a[0] - b[0]) * inv2hu; out[4] = (a[1] - b[1]) * inv2hu; out[5] = (a[2] - b[2]) * inv2hu;
  out[6] = (c[0] - d[0]) * inv2hv; out[7] = (c[1] - d[1]) * inv2hv; out[8] = (c[2] - d[2]) * inv2hv;
}
function uvVelocity(P: Patch, uv: XY, tangent3D: Point, s: MarchScratch): [number, number] | null {
  const d = s.projD;
  derivativesInto(P, uv[0], uv[1], d, s);
  const dux = d[3], duy = d[4], duz = d[5];
  const dvx = d[6], dvy = d[7], dvz = d[8];
  const g11 = dux * dux + duy * duy + duz * duz;
  const g12 = dux * dvx + duy * dvy + duz * dvz;
  const g22 = dvx * dvx + dvy * dvy + dvz * dvz;
  const det = g11 * g22 - g12 * g12;
  if (!(Math.abs(det) > 1e-300)) return null;
  const r1 = tangent3D[0] * dux + tangent3D[1] * duy + tangent3D[2] * duz;
  const r2 = tangent3D[0] * dvx + tangent3D[1] * dvy + tangent3D[2] * dvz;
  return [(r1 * g22 - r2 * g12) / det, (g11 * r2 - g12 * r1) / det];
}

/**
 * Detects when a marching step between two strictly-inside points arches briefly outside
 * either patch's domain box and re-enters before the step ends (e.g. grazing across a cone rim).
 * Uses the unique interior Hermite cubic extremum on any wall where the UV velocity changes sign.
 */
function findBoxExcursion(
  A: Patch,
  B: Patch,
  prev: { pa: XY; pb: XY; x: Point },
  next: { pa: XY; pb: XY; x: Point },
  t0: Point,
  t1: Point,
  s: MarchScratch,
  withinTolerance: (h: { pa: XY; pb: XY; x: Point }) => boolean,
  strictlyInside: (h: { pa: XY; pb: XY; x: Point }) => boolean,
): { pa: XY; pb: XY; x: Point } | null {
  const chord = len(sub(next.x, prev.x));
  if (!(chord > 1e-12)) return null;
  let bestS = Infinity;
  let bestHit: { pa: XY; pb: XY; x: Point } | null = null;
  const T0 = scale(t0, chord);
  const T1 = scale(t1, chord);
  for (let pi = 0; pi < 2; pi++) {
    const P = pi === 0 ? A : B;
    const p0 = pi === 0 ? prev.pa : prev.pb;
    const p1 = pi === 0 ? next.pa : next.pb;
    if (!inside(P, p1)) continue;
    const stepUv = dist2(p1, p0);
    const [[u0, v0], [u1, v1]] = P.box;
    const nearU = Math.min(p0[0], p1[0]) - u0 < stepUv || u1 - Math.max(p0[0], p1[0]) < stepUv;
    const nearV = Math.min(p0[1], p1[1]) - v0 < stepUv || v1 - Math.max(p0[1], p1[1]) < stepUv;
    if (!nearU && !nearV) continue;
    const vel0 = uvVelocity(P, p0, T0, s);
    const vel1 = uvVelocity(P, p1, T1, s);
    if (!vel0 || !vel1) continue;
    for (let ax = 0; ax < 2; ax++) {
      if ((ax === 0 && !nearU) || (ax === 1 && !nearV)) continue;
      const m0 = vel0[ax], m1 = vel1[ax];
      const approachingHigh = m0 > 0 && m1 < 0;
      const approachingLow = m0 < 0 && m1 > 0;
      if (!approachingHigh && !approachingLow) continue;
      const q0 = p0[ax], q1 = p1[ax];
      const lo = P.box[0][ax], hi = P.box[1][ax];
      const qa = 6 * (q0 - q1) + 3 * (m0 + m1);
      const qb = 6 * (q1 - q0) - 4 * m0 - 2 * m1;
      const qc = m0;
      let sStar: number;
      if (Math.abs(qa) < 1e-12 * (Math.abs(qb) + Math.abs(qc) + 1)) {
        sStar = Math.abs(qb) > 1e-30 ? -qc / qb : -1;
      } else {
        const disc = Math.max(0, qb * qb - 4 * qa * qc);
        const sq = Math.sqrt(disc);
        const r1 = (-qb - sq) / (2 * qa), r2 = (-qb + sq) / (2 * qa);
        sStar = (r1 > 0 && r1 < 1) ? r1 : r2;
      }
      if (!(sStar > 1e-6 && sStar < 1 - 1e-6) || sStar >= bestS) continue;
      const s2 = sStar * sStar, s3 = s2 * sStar;
      const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + sStar, h01 = -2 * s3 + 3 * s2, h11 = s3 - s2;
      const qStar = h00 * q0 + h10 * m0 + h01 * q1 + h11 * m1;
      const span = Math.max(1, hi - lo);
      if (approachingHigh ? qStar < hi - 1e-12 * span : qStar > lo + 1e-12 * span) continue;
      const guessStar: Point = [
        h00 * prev.x[0] + h10 * T0[0] + h01 * next.x[0] + h11 * T1[0],
        h00 * prev.x[1] + h10 * T0[1] + h01 * next.x[1] + h11 * T1[1],
        h00 * prev.x[2] + h10 * T0[2] + h01 * next.x[2] + h11 * T1[2],
      ];
      const dh00 = 6 * s2 - 6 * sStar, dh10 = 3 * s2 - 4 * sStar + 1, dh01 = -6 * s2 + 6 * sStar, dh11 = 3 * s2 - 2 * sStar;
      const tanVec: Point = [
        dh00 * prev.x[0] + dh10 * T0[0] + dh01 * next.x[0] + dh11 * T1[0],
        dh00 * prev.x[1] + dh10 * T0[1] + dh01 * next.x[1] + dh11 * T1[1],
        dh00 * prev.x[2] + dh10 * T0[2] + dh01 * next.x[2] + dh11 * T1[2],
      ];
      const tanNorm = len(tanVec) > 1e-12 ? unit(tanVec) : t0;
      const paSeed: XY = [prev.pa[0] + sStar * (next.pa[0] - prev.pa[0]), prev.pa[1] + sStar * (next.pa[1] - prev.pa[1])];
      const pbSeed: XY = [prev.pb[0] + sStar * (next.pb[0] - prev.pb[0]), prev.pb[1] + sStar * (next.pb[1] - prev.pb[1])];
      const mid = onBoth(A, B, project(A, guessStar, paSeed, s), project(B, guessStar, pbSeed, s), s, { o: guessStar, n: tanNorm });
      if (mid && withinTolerance(mid) && !strictlyInside(mid) && dotSub(mid.x, prev.x, t0) > 0) {
        bestS = sStar;
        bestHit = mid;
      }
    }
  }
  return bestHit;
}

const inside = (P: Patch, p: XY, slack = 0) => p[0] >= P.box[0][0] - slack && p[0] <= P.box[1][0] + slack && p[1] >= P.box[0][1] - slack && p[1] <= P.box[1][1] + slack;
/** Nearest point of a patch to x by Newton (from a start), unclamped (callers test the box). */
function project(P: Patch, x: Point, start: XY, s: MarchScratch): XY {
  let pu = start[0], pv = start[1];
  const x0 = x[0], x1 = x[1], x2 = x[2];
  const projD = s.projD;
  for (let it = 0; it < 30; it++) {
    derivativesInto(P, pu, pv, projD, s);
    const rx = x0 - projD[0], ry = x1 - projD[1], rz = x2 - projD[2];
    const dux = projD[3], duy = projD[4], duz = projD[5];
    const dvx = projD[6], dvy = projD[7], dvz = projD[8];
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
function onBoth(A: Patch, B: Patch, pa: XY, pb: XY, s: MarchScratch, plane?: { o: Point; n: Point }): { pa: XY; pb: XY; x: Point } | null {
  const m = plane ? 4 : 3;
  let pa0 = pa[0], pa1 = pa[1], pb0 = pb[0], pb1 = pb[1];
  if (!Number.isFinite(pa0) || !Number.isFinite(pa1) || !Number.isFinite(pb0) || !Number.isFinite(pb1)) return null;
  const da = s.da, db = s.db, rows = s.rows, JJ = s.JJ, rhs = s.rhs, sol = s.sol;
  const r0 = rows[0], r1 = rows[1], r2 = rows[2], r3 = rows[3];
  for (let it = 0; it < 40; it++) {
    derivativesInto(A, pa0, pa1, da, s);
    derivativesInto(B, pb0, pb1, db, s);
    const fx = da[0] - db[0], fy = da[1] - db[1], fz = da[2] - db[2];
    // Rows: F (3) and optionally n·(PA − o) (1); columns: a0, a1, b0, b1.
    r0[0] = da[3]; r0[1] = da[6]; r0[2] = -db[3]; r0[3] = -db[6]; r0[4] = -fx;
    r1[0] = da[4]; r1[1] = da[7]; r1[2] = -db[4]; r1[3] = -db[7]; r1[4] = -fy;
    r2[0] = da[5]; r2[1] = da[8]; r2[2] = -db[5]; r2[3] = -db[8]; r2[4] = -fz;
    if (plane) {
      const pn = plane.n, po = plane.o;
      r3[0] = pn[0] * da[3] + pn[1] * da[4] + pn[2] * da[5];
      r3[1] = pn[0] * da[6] + pn[1] * da[7] + pn[2] * da[8];
      r3[2] = 0; r3[3] = 0;
      r3[4] = -(pn[0] * (da[0] - po[0]) + pn[1] * (da[1] - po[1]) + pn[2] * (da[2] - po[2]));
    }
    // Minimum-norm least squares: solve (J Jᵀ) y = rhs, step = Jᵀ y.
    for (let i = 0; i < m; i++) {
      const r = rows[i], row = JJ[i];
      for (let k = 0; k < m; k++) { const q = rows[k]; row[k] = dot(r, q) + r[3] * q[3]; }
      rhs[i] = r[4];
    }
    if (!solveInto(JJ, rhs, sol, m)) return null;
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
    for (let i = 0; i < m; i++) { const ri = rows[i], yi = sol[i]; s0 += ri[0] * yi; s1 += ri[1] * yi; s2 += ri[2] * yi; s3 += ri[3] * yi; }
    pa0 += s0; pa1 += s1; pb0 += s2; pb1 += s3;
    if (!Number.isFinite(pa0) || !Number.isFinite(pa1) || !Number.isFinite(pb0) || !Number.isFinite(pb1)) return null;
    if (Math.abs(s0) + Math.abs(s1) + Math.abs(s2) + Math.abs(s3) < 1e-14 * (1 + Math.abs(pa0) + Math.abs(pa1) + Math.abs(pb0) + Math.abs(pb1))) break;
  }
  const paRes: XY = [pa0, pa1], pbRes: XY = [pb0, pb1];
  const xa = A.at(paRes), xb = B.at(pbRes);
  return { pa: paRes, pb: pbRes, x: midpoint3(xa, xb) };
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
function normalOf(P: Patch, p: XY, s: MarchScratch): Point {
  const u = p[0], v = p[1];
  const normD = s.normD, uv = s.uv;
  let dux: number, duy: number, duz: number, dvx: number, dvy: number, dvz: number;
  const d1 = (P as PatchWithD1).d1;
  if (d1 && d1(p, normD)) {
    dux = normD[3]; duy = normD[4]; duz = normD[5];
    dvx = normD[6]; dvy = normD[7]; dvz = normD[8];
  } else {
    const b0 = P.box[0], b1 = P.box[1];
    const hu = 1e-6 * (b1[0] - b0[0] || 1), hv = 1e-6 * (b1[1] - b0[1] || 1);
    uv[0] = u + hu; uv[1] = v; const a = P.at(uv);
    uv[0] = u - hu; uv[1] = v; const b = P.at(uv);
    uv[0] = u; uv[1] = v + hv; const c = P.at(uv);
    uv[0] = u; uv[1] = v - hv; const d = P.at(uv);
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
/** Points where two triangles cross (zero-alloc scalar Möller–Trumbore on edges, appends into `out`). */
function triangleCrossingsScalar(
  a0x: number, a0y: number, a0z: number, a1x: number, a1y: number, a1z: number, a2x: number, a2y: number, a2z: number,
  b0x: number, b0y: number, b0z: number, b1x: number, b1y: number, b1z: number, b2x: number, b2y: number, b2z: number,
  out: Point[],
): void {
  out.length = 0;
  edgeTriCrossing(a0x, a0y, a0z, a1x, a1y, a1z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z, out);
  edgeTriCrossing(b0x, b0y, b0z, b1x, b1y, b1z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, out);
  edgeTriCrossing(a1x, a1y, a1z, a2x, a2y, a2z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z, out);
  edgeTriCrossing(b1x, b1y, b1z, b2x, b2y, b2z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, out);
  edgeTriCrossing(a2x, a2y, a2z, a0x, a0y, a0z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z, out);
  edgeTriCrossing(b2x, b2y, b2z, b0x, b0y, b0z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, out);
}

/** Flat (n+1)x(n+1) patch evaluation grid: 5 doubles per sample [u, v, x, y, z] + per-row AABBs + patch AABB + extent. */
interface FlatPatchGrid {
  readonly data: Float64Array;
  readonly rowBoxes: Float64Array;
  readonly min: Point;
  readonly max: Point;
  readonly extent: number;
}
interface FlatTriBuf {
  offs: Int32Array;
  boxes: Float64Array;
  cap: number;
}
function ensureFlatTriBuf(buf: FlatTriBuf, need: number): void {
  if (buf.cap >= need) return;
  buf.cap = need;
  buf.offs = new Int32Array(need * 3);
  buf.boxes = new Float64Array(need * 6);
}

const patchGridCache = new WeakMap<Patch, { n: number; u0: number; v0: number; u1: number; v1: number; grid: FlatPatchGrid }>();
/** Fill flat triangle offset/AABB buffers for all grid triangles overlapping [ox0..oz1], with per-row AABB culling. */
function fillGridTrianglesInBox(
  grid: FlatPatchGrid, n: number,
  ox0: number, oy0: number, oz0: number, ox1: number, oy1: number, oz1: number,
  buf: FlatTriBuf,
): number {
  ensureFlatTriBuf(buf, n * n * 2);
  const data = grid.data, rowBoxes = grid.rowBoxes, offs = buf.offs, boxes = buf.boxes;
  const stride = (n + 1) * 5;
  let count = 0;
  for (let i = 0; i < n; i++) {
    const rb = i * 6;
    if (rowBoxes[rb] > ox1 || rowBoxes[rb + 3] < ox0 || rowBoxes[rb + 1] > oy1 || rowBoxes[rb + 4] < oy0 || rowBoxes[rb + 2] > oz1 || rowBoxes[rb + 5] < oz0) continue;
    const row0 = i * stride, row1 = row0 + stride;
    for (let j = 0; j < n; j++) {
      const c00 = row0 + j * 5, c10 = row1 + j * 5, c11 = c10 + 5, c01 = c00 + 5;
      const p00x = data[c00 + 2], p00y = data[c00 + 3], p00z = data[c00 + 4];
      const p11x = data[c11 + 2], p11y = data[c11 + 3], p11z = data[c11 + 4];
      const xLo01 = p00x < p11x ? p00x : p11x, xHi01 = p00x > p11x ? p00x : p11x;
      const yLo01 = p00y < p11y ? p00y : p11y, yHi01 = p00y > p11y ? p00y : p11y;
      const zLo01 = p00z < p11z ? p00z : p11z, zHi01 = p00z > p11z ? p00z : p11z;
      // Triangle 1: (c00, c10, c11)
      const p10x = data[c10 + 2], minX1 = p10x < xLo01 ? p10x : xLo01;
      if (minX1 <= ox1) {
        const maxX1 = p10x > xHi01 ? p10x : xHi01;
        if (maxX1 >= ox0) {
          const p10y = data[c10 + 3], minY1 = p10y < yLo01 ? p10y : yLo01;
          if (minY1 <= oy1) {
            const maxY1 = p10y > yHi01 ? p10y : yHi01;
            if (maxY1 >= oy0) {
              const p10z = data[c10 + 4], minZ1 = p10z < zLo01 ? p10z : zLo01;
              if (minZ1 <= oz1) {
                const maxZ1 = p10z > zHi01 ? p10z : zHi01;
                if (maxZ1 >= oz0) {
                  const o3 = count * 3, o6 = count * 6;
                  offs[o3] = c00; offs[o3 + 1] = c10; offs[o3 + 2] = c11;
                  boxes[o6] = minX1; boxes[o6 + 1] = minY1; boxes[o6 + 2] = minZ1;
                  boxes[o6 + 3] = maxX1; boxes[o6 + 4] = maxY1; boxes[o6 + 5] = maxZ1;
                  count++;
                }
              }
            }
          }
        }
      }
      // Triangle 2: (c00, c11, c01)
      const p01x = data[c01 + 2], minX2 = p01x < xLo01 ? p01x : xLo01;
      if (minX2 <= ox1) {
        const maxX2 = p01x > xHi01 ? p01x : xHi01;
        if (maxX2 >= ox0) {
          const p01y = data[c01 + 3], minY2 = p01y < yLo01 ? p01y : yLo01;
          if (minY2 <= oy1) {
            const maxY2 = p01y > yHi01 ? p01y : yHi01;
            if (maxY2 >= oy0) {
              const p01z = data[c01 + 4], minZ2 = p01z < zLo01 ? p01z : zLo01;
              if (minZ2 <= oz1) {
                const maxZ2 = p01z > zHi01 ? p01z : zHi01;
                if (maxZ2 >= oz0) {
                  const o3 = count * 3, o6 = count * 6;
                  offs[o3] = c00; offs[o3 + 1] = c11; offs[o3 + 2] = c01;
                  boxes[o6] = minX2; boxes[o6 + 1] = minY2; boxes[o6 + 2] = minZ2;
                  boxes[o6 + 3] = maxX2; boxes[o6 + 4] = maxY2; boxes[o6 + 5] = maxZ2;
                  count++;
                }
              }
            }
          }
        }
      }
    }
  }
  return count;
}
const boxesMeet = (t: { min: Point; max: Point }, b: { min: Point; max: Point }, tol: number) =>
  t.max[0] >= b.min[0] - tol && t.min[0] <= b.max[0] + tol && t.max[1] >= b.min[1] - tol && t.min[1] <= b.max[1] + tol && t.max[2] >= b.min[2] - tol && t.min[2] <= b.max[2] + tol;

/**
 * Resolves the intersection curve tangent at `(pa, pb)`, projecting `fallbackDir` onto the shared tangent plane
 * when `|nA x nB| <= crossFloor` (where finite-difference normals make `nA x nB` noise-dominated).
 */
function tangentAtEndpoint(
  A: Patch,
  B: Patch,
  pa: XY,
  pb: XY,
  fallbackDir: Point,
  scratch: MarchScratch,
  crossFloor = 1e-2,
): Point {
  const nAE = normalOf(A, pa, scratch), nBE = normalOf(B, pb, scratch);
  const cEnd = cross(nAE, nBE);
  if (len(cEnd) > crossFloor) {
    const u = unit(cEnd);
    return dot(u, fallbackDir) >= 0 ? u : neg(u);
  }
  const nAvg = addScaled(nAE, nBE, dot(nAE, nBE) >= 0 ? 1 : -1);
  const nLen = len(nAvg);
  if (nLen > 1e-12) {
    const nU = div3(nAvg, nLen);
    const tProj = reject3(fallbackDir, nU);
    if (len(tProj) > 1e-12) return unit(tProj);
  }
  return fallbackDir;
}

/**
 * Finishes a marching curve that slows down or stalls near a patch tangency right ahead of a box boundary,
 * locating the boundary crossing or tangent-kiss endpoint by 1D root/transition bisection along the wall.
 */
function finishTangentBoundary(
  A: Patch,
  B: Patch,
  pa: XY,
  pb: XY,
  x: Point,
  t: Point,
  h: number,
  tol: number,
  scratch: MarchScratch,
): { pa: XY; pb: XY; x: Point; tan: Point } | null {
  const nA0 = normalOf(A, pa, scratch), nB0 = normalOf(B, pb, scratch);
  const align = dot(nA0, nB0) >= 0 ? 1 : -1;
  // Higher-order (G2) osculation makes |nA x nB| = O(s^2) drop below 1e-4 up to ~1.5h ahead of the true corner,
  // while bounding lookahead near one step avoids jumping across padded tangent quadric seams.
  const maxFinishDist = Math.max(1.5 * h, 25 * tol);
  const epsStep = clamp(0.05 * h, 1e-6, 0.05);
  // Rank 3: exact sd/phi/bound root crossing; Rank 2: tangent wall hit on the predicted ray.
  let best: { pa: XY; pb: XY; x: Point; dist: number; rank: number } | null = null;
  const evalWall = (
    P: Patch,
    Q: Patch,
    axis: 0 | 1,
    edge: number,
    s: number,
    sMin: number,
    sMax: number,
    qSeed: XY,
  ) => {
    const uvP: XY = axis === 0 ? [edge, s] : [s, edge];
    const p3 = P.at(uvP);
    const uvQ = project(Q, p3, qSeed, scratch);
    const q3 = Q.at(uvQ);
    const nQ = normalOf(Q, uvQ, scratch);
    const nP = normalOf(P, uvP, scratch);
    const sd = dotSub(p3, q3, nQ);
    const span = sMax - sMin;
    const ds = Math.max(1e-7 * Math.max(1, span), 1e-6 * span);
    const sLo = Math.max(sMin, s - ds), sHi = Math.min(sMax, s + ds);
    const dVec = sub(P.at(axis === 0 ? [edge, sHi] : [sHi, edge]), P.at(axis === 0 ? [edge, sLo] : [sLo, edge]));
    const dLen = len(dVec);
    const phi = dLen > 1e-12 ? dotSub(scale(nQ, align), nP, div3(dVec, dLen)) : 0;
    const inQ = inside(Q, uvQ, 1e-9);
    return { uvP, uvQ, p3, q3, sd, phi, inQ };
  };
  const accept = (P: Patch, Q: Patch, uvP: XY, uvQ: XY, p3: Point, q3: Point, rank: number) => {
    if (!inside(P, uvP, 1e-9) || !inside(Q, uvQ, 1e-9)) return;
    if (len(sub(p3, q3)) > tol) return;
    const mid = midpoint3(p3, q3);
    const diff = sub(mid, x);
    const dist = len(diff);
    if (dist > maxFinishDist || dot(diff, t) <= -1e-9 * h) return;
    const finalPa = P === A ? uvP : uvQ;
    const finalPb = P === A ? uvQ : uvP;
    if (!best || rank > best.rank || (rank === best.rank && dist < best.dist)) {
      best = { pa: finalPa, pb: finalPb, x: mid, dist, rank };
    }
  };
  for (const [P, Q, p, q] of [[A, B, pa, pb], [B, A, pb, pa]] as const) {
    const pProbe = project(P, addScaled(x, t, epsStep), p, scratch);
    const rates: XY = [(pProbe[0] - p[0]) / epsStep, (pProbe[1] - p[1]) / epsStep];
    const uvSpeed = len2(rates);
    for (const axis of [0, 1] as const) {
      const rate = rates[axis], sRate = rates[1 - axis];
      // Skip walls the curve runs nearly parallel to (e.g. a tangent spline grazing its own seam);
      // finishing onto such a wall creates tiny micro-slivers along the seam.
      if (!(Math.abs(rate) > 0.05 * uvSpeed)) continue;
      const [sMin, sMax] = [P.box[0][1 - axis], P.box[1][1 - axis]];
      const span = sMax - sMin;
      if (!(span > 0)) continue;
      for (const edge of [P.box[0][axis], P.box[1][axis]]) {
        const delta = edge - p[axis];
        if (Math.abs(delta) > 1e-9 && delta * rate <= 0) continue;
        const sEst = Math.abs(rate) > 1e-12 ? Math.max(0, delta / rate) : (Math.abs(delta) <= tol ? 0 : Infinity);
        if (!(sEst <= 2 * maxFinishDist)) continue;
        const sPred = clamp(p[1 - axis] + sRate * sEst, sMin, sMax);
        const hw = Math.min(span, Math.max(2 * sEst * (Math.abs(sRate) + 0.5) + Math.min(0.05 * span, 2 * tol), 1e-3 * span));
        const a = Math.max(sMin, sPred - hw), b = Math.min(sMax, sPred + hw);
        if (!(b > a)) continue;
        const evPred = evalWall(P, Q, axis, edge, sPred, sMin, sMax, q);
        if (evPred.inQ && Math.abs(evPred.phi) <= 1e-11 && len(sub(evPred.p3, evPred.q3)) <= tol) {
          accept(P, Q, evPred.uvP, evPred.uvQ, evPred.p3, evPred.q3, 2);
        }
        const samples = 24;
        let curSeed = q;
        const ptsSample: ReturnType<typeof evalWall>[] = [];
        const sVals: number[] = [];
        for (let i = 0; i <= samples; i++) {
          const s = a + (b - a) * (i / samples);
          const ev = evalWall(P, Q, axis, edge, s, sMin, sMax, curSeed);
          curSeed = ev.uvQ;
          sVals.push(s);
          ptsSample.push(ev);
        }
        const fdMarginU = 1e-4 * Math.max(1, Q.box[1][0] - Q.box[0][0]);
        const fdMarginV = 1e-4 * Math.max(1, Q.box[1][1] - Q.box[0][1]);
        const nearQEdge = (uv: XY) => uv[0] <= Q.box[0][0] + fdMarginU || uv[0] >= Q.box[1][0] - fdMarginU || uv[1] <= Q.box[0][1] + fdMarginV || uv[1] >= Q.box[1][1] - fdMarginV;
        for (let i = 0; i < samples; i++) {
          const s0 = sVals[i], s1 = sVals[i + 1], e0 = ptsSample[i], e1 = ptsSample[i + 1];
          // Guard against ~5e-9 normalOf finite-difference noise when the stencil straddles Q.box near a shared corner.
          const phiFloor = (nearQEdge(e0.uvQ) || nearQEdge(e1.uvQ)) ? 1e-7 : 1e-10;
          const realSd = e0.inQ && e1.inQ && e0.sd * e1.sd <= 0 && Math.abs(e0.sd) > 1e-11 && Math.abs(e1.sd) > 1e-11;
          const realPhi = e0.inQ && e1.inQ && e0.phi * e1.phi <= 0 && Math.abs(e0.phi) > phiFloor && Math.abs(e1.phi) > phiFloor;
          const bisectMode = realSd ? 'sd' : realPhi ? 'phi' : e0.inQ !== e1.inQ ? 'bound' : null;
          if (!bisectMode) continue;
          let lo = s0, hi = s1, vLo = e0, vHi = e1;
          for (let k = 0; k < 44; k++) {
            const m = 0.5 * (lo + hi);
            const em = evalWall(P, Q, axis, edge, m, sMin, sMax, vLo.uvQ);
            if (bisectMode === 'sd') {
              if (vLo.sd * em.sd <= 0) { hi = m; vHi = em; } else { lo = m; vLo = em; }
            } else if (bisectMode === 'phi') {
              if (vLo.phi * em.phi <= 0) { hi = m; vHi = em; } else { lo = m; vLo = em; }
            } else {
              if (vLo.inQ !== em.inQ) { hi = m; vHi = em; } else { lo = m; vLo = em; }
            }
          }
          const finalEv = vLo.inQ && (!vHi.inQ || len(sub(vLo.p3, vLo.q3)) <= len(sub(vHi.p3, vHi.q3))) ? vLo : vHi;
          accept(P, Q, finalEv.uvP, finalEv.uvQ, finalEv.p3, finalEv.q3, 3);
        }
      }
    }
  }
  if (!best) return null;
  const chosen: { pa: XY; pb: XY; x: Point; dist: number } = best;
  return { pa: chosen.pa, pb: chosen.pb, x: chosen.x, tan: tangentAtEndpoint(A, B, chosen.pa, chosen.pb, t, scratch) };
}
/** Outward-rounded upper bound on `a + b` using exact Knuth `twoSum` (#28458). */
function outwardSumUp(a: number, b: number): number {
  const [s, e] = twoSum(a, b);
  return e > 0 ? s + Math.max(2 * e, Math.abs(s) * Number.EPSILON) : s;
}

/** Outward-rounded lower bound on `a - b` using exact Knuth `twoDiff` (#28458). */
function outwardDiffDown(a: number, b: number): number {
  const [s, e] = twoDiff(a, b);
  return e < 0 ? s - Math.max(-2 * e, Math.abs(s) * Number.EPSILON) : s;
}

/** Outward-rounded upper bound on the Euclidean distance between two 3D points using `twoDiff`/`twoSum` (#28458). */
function certifiedDistanceUpperBound(
  a0: number, a1: number, a2: number,
  b0: number, b1: number, b2: number,
): number {
  const [d0, e0] = twoDiff(a0, b0);
  const [d1, e1] = twoDiff(a1, b1);
  const [d2, e2] = twoDiff(a2, b2);
  const h0 = outwardSumUp(Math.abs(d0), Math.abs(e0));
  const h1 = outwardSumUp(Math.abs(d1), Math.abs(e1));
  const h2 = outwardSumUp(Math.abs(d2), Math.abs(e2));
  return Math.hypot(h0, h1, h2) * (1 + 4 * Number.EPSILON);
}

function nearestPatchGridUV(G: FlatPatchGrid, x: Point): XY {
  const data = G.data, xx = x[0], xy = x[1], xz = x[2];
  let bestOff = 0, bestD2 = Infinity;
  for (let off = 0; off < data.length; off += 5) {
    const dx = data[off + 2] - xx, dy = data[off + 3] - xy, dz = data[off + 4] - xz;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < bestD2) { bestD2 = d2; bestOff = off; }
  }
  return [data[bestOff], data[bestOff + 1]];
}

function* generatePatchIntersectionSeeds(
  A: Patch,
  B: Patch,
  GA: FlatPatchGrid,
  GB: FlatPatchGrid,
  explicitSeeds: readonly Point[] | undefined,
  raw: readonly { readonly x: Point; readonly ua: XY; readonly ub: XY }[],
  h: number,
  tol: number,
  scratch: MarchScratch,
  withinTolerance: (r: NonNullable<ReturnType<typeof onBoth>>) => boolean,
  near: (x: Point, r: number) => boolean,
  skipNear: ((x: Point, r: number) => boolean) | undefined,
): Generator<{ hit: NonNullable<ReturnType<typeof onBoth>>; explicit: boolean }> {
  for (const x of explicitSeeds ?? []) {
    const s = onBoth(A, B, project(A, x, nearestPatchGridUV(GA, x), scratch), project(B, x, nearestPatchGridUV(GB, x), scratch), scratch);
    if (s && withinTolerance(s) && len(sub(s.x, x)) <= 100 * tol && inside(A, s.pa, 1e-9) && inside(B, s.pb, 1e-9)) yield { hit: s, explicit: true };
  }
  for (const c of raw) {
    // A crossing well within a traced chain's reach refines onto that chain: skipped unrefined.
    if (near(c.x, h / 2) || skipNear?.(c.x, h / 2)) continue;
    const s = onBoth(A, B, project(A, c.x, c.ua, scratch), project(B, c.x, c.ub, scratch), scratch);
    if (s && withinTolerance(s) && inside(A, s.pa, 1e-9) && inside(B, s.pb, 1e-9)) yield { hit: s, explicit: false };
  }
}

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
  /** Locally subdivide curved coarse cells near the partner patch to catch small sub-cell loops (#1543). */
  readonly adaptiveSeeds?: boolean;
  /** Reject coincident 2D overlapping patches early before sweeping or marching (#1543). */
  readonly detectOverlap?: boolean;
  /** Adapt marching step size to local curve turning angle while preserving intersection tolerance (#1543). */
  readonly adaptiveStep?: boolean;
}): IntersectionChain[] {
  const n = options.grid ?? 24, h = options.step, tol = options.tolerance;
  throwIfCancelled();
  if (!Number.isFinite(h) || !(h > 0)) throw new SurfaceIntersectionError('step must be a finite positive number');
  if (!Number.isFinite(tol) || !(tol >= 0)) throw new SurfaceIntersectionError('tolerance must be a finite nonnegative number');
  if (!Number.isFinite(n) || !Number.isInteger(n) || !(n > 0)) throw new SurfaceIntersectionError('grid must be a finite positive integer');
  const scratch = acquireMarchScratch();
  try {
  // A chain point and both parameter tracks must describe the same finite intersection within outward error bounds (#28458).
  const withinTolerance = (r: NonNullable<ReturnType<typeof onBoth>>): boolean => {
    if (!Number.isFinite(r.pa[0]) || !Number.isFinite(r.pa[1]) || !Number.isFinite(r.pb[0]) || !Number.isFinite(r.pb[1])
      || !Number.isFinite(r.x[0]) || !Number.isFinite(r.x[1]) || !Number.isFinite(r.x[2])) return false;
    const a = A.at(r.pa), b = B.at(r.pb);
    const a0 = a[0], a1 = a[1], a2 = a[2], b0 = b[0], b1 = b[1], b2 = b[2], x0 = r.x[0], x1 = r.x[1], x2 = r.x[2];
    return Number.isFinite(a0) && Number.isFinite(a1) && Number.isFinite(a2)
      && Number.isFinite(b0) && Number.isFinite(b1) && Number.isFinite(b2)
      && certifiedDistanceUpperBound(a0, a1, a2, b0, b1, b2) <= tol
      && certifiedDistanceUpperBound(a0, a1, a2, x0, x1, x2) <= tol
      && certifiedDistanceUpperBound(b0, b1, b2, x0, x1, x2) <= tol;
  };
  let budget = options.budget ?? 200000;
  if (!Number.isFinite(budget) || !(budget >= 0)) throw new SurfaceIntersectionError('budget must be a finite nonnegative number');
  const spend = () => { if ((budget & 15) === 0) throwIfCancelled(); if (--budget < 0) throw new SurfaceIntersectionError('too many marching steps (the surfaces touch or overlap along a curve)'); };
  type Hit = NonNullable<ReturnType<typeof onBoth>>;
  const strictlyInside = (r: Hit) => inside(A, r.pa) && inside(B, r.pb);
  // Recovery samples must satisfy the same prediction plane as well as both surfaces.
  const onPredictionPlane = (r: Hit, o: Point, n: Point) => [A.at(r.pa), B.at(r.pb), r.x].every(p => {
    const residual = dotSub(p, o, n);
    return Number.isFinite(residual) && Math.abs(residual) <= tol;
  });
  // Narrow only a valid inside/outside bracket; a failed correction is never an outside sample.
  const boundary = (start: Hit, outside: Hit, t: Point, recovery = false): Hit => {
    if (!strictlyInside(start) || strictlyInside(outside) || !withinTolerance(start) || !withinTolerance(outside)) throw new SurfaceIntersectionError('boundary bracket has no inside starting point');
    let lo = 0, hi = 1, last = start;
    for (let it = 0; it < 40; it++) {
      spend();
      const m = (lo + hi) / 2, g = addScaled(start.x, sub(outside.x, start.x), m), r = onBoth(A, B, project(A, g, start.pa, scratch), project(B, g, start.pb, scratch), scratch, { o: g, n: t });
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
      const a0 = a, b0 = b;
      const g = 0.5 * (Math.sqrt(5) - 1), pt = (w: number): XY => k === 0 ? [at, w] : [w, at];
      // Clamp projected UV to Q.box so flat G2 osculation zones do not score zero outside Q's domain.
      const clampedDist = (w: number): number => {
        const xw = P.at(pt(w)), qp = project(Q, xw, q0, scratch);
        return len(sub(xw, Q.at([clamp(qp[0], Q.box[0][0], Q.box[1][0]), clamp(qp[1], Q.box[0][1], Q.box[1][1])])));
      };
      let c = b - g * (b - a), e = a + g * (b - a), fc = clampedDist(c), fe = clampedDist(e);
      for (let it = 0; it < 80 && b - a > 1e-15 * (1 + Math.abs(a)); it++) {
        spend();
        if (fc < fe) { b = e; e = c; fe = fc; c = b - g * (b - a); fc = clampedDist(c); }
        else { a = c; c = e; fc = fe; e = a + g * (b - a); fe = clampedDist(e); }
      }
      const w = fc < fe ? c : e, pp = pt(w), x = P.at(pp), qq = project(Q, x, q0, scratch);
      const makeHit = (ppIn: XY, qqIn: XY, xIn: Point): Hit =>
        s ? { pa: qqIn, pb: ppIn, x: midpoint3(Q.at(qqIn), xIn) } : { pa: ppIn, pb: qqIn, x: midpoint3(xIn, Q.at(qqIn)) };
      const r = makeHit(pp, qq, x);
      if (withinTolerance(r) && inside(Q, qq, 1e-9) && len(sub(r.x, last.x)) <= len(sub(outside.x, last.x))) {
        // Golden section can settle inside a 1e-14 flat G2 basin; walk forward to Q's boundary when crossed.
        const tryBound = (endW: number): Hit | null => {
          const xe = P.at(pt(endW)), qe = project(Q, xe, qq, scratch);
          if (inside(Q, qe, 1e-9)) return null;
          let inW = w, outW = endW, bestPp = pp, bestQq = qq, bestX = x;
          for (let it = 0; it < 44; it++) {
            const mw = 0.5 * (inW + outW), mp = pt(mw), mx = P.at(mp), mq = project(Q, mx, bestQq, scratch);
            if (inside(Q, mq, 1e-9)) { inW = mw; bestPp = mp; bestQq = mq; bestX = mx; } else outW = mw;
          }
          const rc = makeHit(bestPp, bestQq, bestX);
          return len(sub(bestX, Q.at(bestQq))) <= 1e-8 && withinTolerance(rc) && len(sub(rc.x, last.x)) <= len(sub(outside.x, last.x)) ? rc : null;
        };
        if (len(sub(x, Q.at(qq))) <= 1e-8) {
          const rc = o[j] >= p[j] ? (tryBound(b0) ?? tryBound(a0)) : (tryBound(a0) ?? tryBound(b0));
          if (rc) return rc;
        }
        return r;
      }
    }
    return null;
  };
  /**
   * Extends a boundary stop when the curve only grazed a side bound within machine/solver noise
   * (e.g. a cubically osculating G2 blend edge) and continues cleanly along `tDir` to the true
   * transverse exit or corner. Zero-effect on genuine transverse crossings.
   */
  const extendGrazingBoundary = (last: Hit, outside: Hit, tDir: Point): Hit | null => {
    const grazeTol = Math.min(1e-8, tol * 1e-3);
    const minTravel = 1e-6;
    if (!(grazeTol > 0)) return null;
    const clampUV = (P: Patch, q: XY): XY => [
      clamp(q[0], P.box[0][0], P.box[1][0]),
      clamp(q[1], P.box[0][1], P.box[1][1]),
    ];
    const fitsBox = (r: Hit, sAu0: number, sAu1: number, sAv0: number, sAv1: number, sBu0: number, sBu1: number, sBv0: number, sBv1: number): boolean => {
      const [[au0, av0], [au1, av1]] = A.box, [[bu0, bv0], [bu1, bv1]] = B.box;
      if (r.pa[0] < outwardDiffDown(au0, sAu0) || r.pa[0] > outwardSumUp(au1, sAu1)
        || r.pa[1] < outwardDiffDown(av0, sAv0) || r.pa[1] > outwardSumUp(av1, sAv1)) return false;
      if (r.pb[0] < outwardDiffDown(bu0, sBu0) || r.pb[0] > outwardSumUp(bu1, sBu1)
        || r.pb[1] < outwardDiffDown(bv0, sBv0) || r.pb[1] > outwardSumUp(bv1, sBv1)) return false;
      const ca = clampUV(A, r.pa), cb = clampUV(B, r.pb);
      const ax = A.at(ca), bx = B.at(cb);
      return certifiedDistanceUpperBound(ax[0], ax[1], ax[2], bx[0], bx[1], bx[2]) <= grazeTol;
    };
    const withinAllGraze = (r: Hit) => fitsBox(r, grazeTol, grazeTol, grazeTol, grazeTol, grazeTol, grazeTol, grazeTol, grazeTol);
    // If the overshot sample itself barely grazed without leaving the corner/wall, probe ahead along tDir.
    let farOut = outside;
    if (withinAllGraze(farOut)) {
      let cur = farOut, probeSteps = 0;
      for (; probeSteps < 3; probeSteps++) {
        let advanced: Hit | null = null;
        for (let tries = 0, step = h; tries < 6 && !advanced; tries++, step /= 2) {
          spend();
          const guess = addScaled(cur.x, tDir, step);
          const r = onBoth(A, B, project(A, guess, cur.pa, scratch), project(B, guess, cur.pb, scratch), scratch, { o: guess, n: tDir });
          if (r && withinTolerance(r) && len(sub(r.x, guess)) < step && dotSub(r.x, cur.x, tDir) > 0) advanced = r;
        }
        if (!advanced) break;
        farOut = advanced;
        if (!withinAllGraze(farOut)) break;
        cur = farOut;
      }
    }
    const bisectGrazing = (
      aHit: Hit, bHit: Hit, loInit: number, hiInit: number,
      sAu0: number, sAu1: number, sAv0: number, sAv1: number, sBu0: number, sBu1: number, sBv0: number, sBv1: number,
    ): { hit: Hit; m: number; hi: number } => {
      let lo = loInit, hi = hiInit, best = aHit;
      for (let it = 0; it < 40; it++) {
        spend();
        const m = 0.5 * (lo + hi);
        const g = addScaled(aHit.x, sub(bHit.x, aHit.x), m);
        const r = onBoth(A, B, project(A, g, best.pa, scratch), project(B, g, best.pb, scratch), scratch, { o: g, n: tDir });
        if (!r || !withinTolerance(r)) { hi = m; continue; }
        if (fitsBox(r, sAu0, sAu1, sAv0, sAv1, sBu0, sBu1, sBv0, sBv1)) { lo = m; best = r; }
        else hi = m;
      }
      return { hit: best, m: lo, hi };
    };
    const pass1 = bisectGrazing(last, farOut, 0, 1, grazeTol, grazeTol, grazeTol, grazeTol, grazeTol, grazeTol, grazeTol, grazeTol);
    if (len(sub(pass1.hit.x, last.x)) <= minTravel) return null;
    // Refine at exact zero slack on any transverse bound that stays strictly inside at the midpoint of [last, pass1].
    const mMid = 0.5 * pass1.m;
    const gMid = addScaled(last.x, sub(farOut.x, last.x), mMid);
    const midHit = onBoth(A, B, project(A, gMid, last.pa, scratch), project(B, gMid, last.pb, scratch), scratch, { o: gMid, n: tDir });
    let refined = pass1.hit;
    if (midHit && withinTolerance(midHit)) {
      const [[au0, av0], [au1, av1]] = A.box, [[bu0, bv0], [bu1, bv1]] = B.box;
      const sTol = 1e-7;
      const sAu0 = midHit.pa[0] - au0 <= sTol ? grazeTol : 0, sAu1 = au1 - midHit.pa[0] <= sTol ? grazeTol : 0;
      const sAv0 = midHit.pa[1] - av0 <= sTol ? grazeTol : 0, sAv1 = av1 - midHit.pa[1] <= sTol ? grazeTol : 0;
      const sBu0 = midHit.pb[0] - bu0 <= sTol ? grazeTol : 0, sBu1 = bu1 - midHit.pb[0] <= sTol ? grazeTol : 0;
      const sBv0 = midHit.pb[1] - bv0 <= sTol ? grazeTol : 0, sBv1 = bv1 - midHit.pb[1] <= sTol ? grazeTol : 0;
      refined = bisectGrazing(last, farOut, mMid, pass1.hi, sAu0, sAu1, sAv0, sAv1, sBu0, sBu1, sBv0, sBv1).hit;
    }
    const paC = clampUV(A, refined.pa), pbC = clampUV(B, refined.pb);
    const out: Hit = { pa: paC, pb: pbC, x: midpoint3(A.at(paC), B.at(pbC)) };
    if (!withinTolerance(out) || len(sub(out.x, last.x)) <= minTravel) return null;
    return out;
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
    const vRowMinMax = new Float64Array((n + 1) * 6);
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    let o0x = 0, o0y = 0, o0z = 0, ext = 0, off = 0;
    for (let i = 0; i <= n; i++) {
      const pu = u0 + du * i / n;
      let rx0 = Infinity, ry0 = Infinity, rz0 = Infinity, rx1 = -Infinity, ry1 = -Infinity, rz1 = -Infinity;
      for (let j = 0; j <= n; j++) {
        const pv = v0 + dv * j / n;
        if (!(Number.isFinite(pu) && Number.isFinite(pv))) throw new SurfaceIntersectionError('grid parameters must be finite');
        scratch.uv[0] = pu; scratch.uv[1] = pv;
        const x = P.at(scratch.uv);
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
        if (px < rx0) rx0 = px; if (px > rx1) rx1 = px;
        if (py < ry0) ry0 = py; if (py > ry1) ry1 = py;
        if (pz < rz0) rz0 = pz; if (pz > rz1) rz1 = pz;
        off += 5;
      }
      const ro = i * 6;
      vRowMinMax[ro] = rx0; vRowMinMax[ro + 1] = ry0; vRowMinMax[ro + 2] = rz0;
      vRowMinMax[ro + 3] = rx1; vRowMinMax[ro + 4] = ry1; vRowMinMax[ro + 5] = rz1;
      if (rx0 < x0) x0 = rx0; if (rx1 > x1) x1 = rx1;
      if (ry0 < y0) y0 = ry0; if (ry1 > y1) y1 = ry1;
      if (rz0 < z0) z0 = rz0; if (rz1 > z1) z1 = rz1;
    }
    const rowBoxes = new Float64Array(n * 6);
    for (let i = 0; i < n; i++) {
      const r0 = i * 6, r1 = r0 + 6;
      rowBoxes[r0] = vRowMinMax[r0] < vRowMinMax[r1] ? vRowMinMax[r0] : vRowMinMax[r1];
      rowBoxes[r0 + 1] = vRowMinMax[r0 + 1] < vRowMinMax[r1 + 1] ? vRowMinMax[r0 + 1] : vRowMinMax[r1 + 1];
      rowBoxes[r0 + 2] = vRowMinMax[r0 + 2] < vRowMinMax[r1 + 2] ? vRowMinMax[r0 + 2] : vRowMinMax[r1 + 2];
      rowBoxes[r0 + 3] = vRowMinMax[r0 + 3] > vRowMinMax[r1 + 3] ? vRowMinMax[r0 + 3] : vRowMinMax[r1 + 3];
      rowBoxes[r0 + 4] = vRowMinMax[r0 + 4] > vRowMinMax[r1 + 4] ? vRowMinMax[r0 + 4] : vRowMinMax[r1 + 4];
      rowBoxes[r0 + 5] = vRowMinMax[r0 + 5] > vRowMinMax[r1 + 5] ? vRowMinMax[r0 + 5] : vRowMinMax[r1 + 5];
    }
    const grid: FlatPatchGrid = { data, rowBoxes, min: [x0, y0, z0], max: [x1, y1, z1], extent: ext };
    patchGridCache.set(P, { n, u0, v0, u1, v1, grid });
    return grid;
  };
  const GA = gridOf(A), GB = gridOf(B);
  // No chain is longer than a few times both patches' size.
  const maxSteps = Math.min(20000, Math.ceil(8 * (GA.extent + GB.extent) / h) + 100);
  const bA = GA, bB = GB;
  const nearestGridUV = (G: FlatPatchGrid, x: Point): XY => {
    const data = G.data, xx = x[0], xy = x[1], xz = x[2];
    let bestOff = 0, bestD2 = Infinity;
    for (let off = 0; off < data.length; off += 5) {
      const dx = data[off + 2] - xx, dy = data[off + 3] - xy, dz = data[off + 4] - xz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestD2) { bestD2 = d2; bestOff = off; }
    }
    return [data[bestOff], data[bestOff + 1]];
  };
  // Early 2D coincident overlap detection (#1543): 3+ non-collinear coincident tangent points in A∩B.
  if (options.detectOverlap && boxesMeet(bA, bB, tol)) {
    const overlapTol = Math.max(tol, 1e-6);
    const minArea2 = Math.max(1e-8, (10 * overlapTol) * (10 * overlapTol));
    const hits2d: Point[] = [];
    const dataA = GA.data;
    const stridePts = Math.max(1, Math.floor((dataA.length / 5) / 25));
    for (let idx = 0; idx < dataA.length; idx += stridePts * 5) {
      const px = dataA[idx + 2], py = dataA[idx + 3], pz = dataA[idx + 4];
      if (px < bB.min[0] - overlapTol || px > bB.max[0] + overlapTol
        || py < bB.min[1] - overlapTol || py > bB.max[1] + overlapTol
        || pz < bB.min[2] - overlapTol || pz > bB.max[2] + overlapTol) continue;
      const pA: Point = [px, py, pz];
      const uvA: XY = [dataA[idx], dataA[idx + 1]];
      const uvB = project(B, pA, nearestGridUV(GB, pA), scratch);
      if (!inside(B, uvB, 1e-9)) continue;
      if (len(sub(pA, B.at(uvB))) > overlapTol) continue;
      if (len(cross(normalOf(A, uvA, scratch), normalOf(B, uvB, scratch))) >= 1e-4) continue;
      hits2d.push(pA);
      if (hits2d.length >= 3) {
        const p0 = hits2d[0];
        for (let i = 1; i < hits2d.length - 1; i++) {
          const e1 = sub(hits2d[i], p0);
          for (let j = i + 1; j < hits2d.length; j++) {
            const areaVec = cross(e1, sub(hits2d[j], p0));
            if (lenSq(areaVec) > minArea2) {
              throw new SurfaceIntersectionError('surfaces overlap over a 2D region');
            }
          }
        }
      }
    }
  }
  // Facet crossings, refined onto both surfaces only when reached (most lie on a chain traced by then).
  const raw: { x: Point; ua: XY; ub: XY }[] = [];
  if (boxesMeet(bA, bB, tol)) {
    const taCount = fillGridTrianglesInBox(GA, n, bB.min[0] - tol, bB.min[1] - tol, bB.min[2] - tol, bB.max[0] + tol, bB.max[1] + tol, bB.max[2] + tol, scratch.taBuf);
    const tbCount = fillGridTrianglesInBox(GB, n, bA.min[0] - tol, bA.min[1] - tol, bA.min[2] - tol, bA.max[0] + tol, bA.max[1] + tol, bA.max[2] + tol, scratch.tbBuf);
    if (taCount && tbCount) {
      // Sweep-and-prune along TB's widest axis with prefix-max pruning; sort matched indices back into
      // original TB order so raw seeds are emitted in the exact same order (bit-identical).
      const sx = bB.max[0] - bB.min[0], sy = bB.max[1] - bB.min[1], sz = bB.max[2] - bB.min[2];
      const axis = sx >= sy && sx >= sz ? 0 : sy >= sz ? 1 : 2;
      if (scratch.tbOrder.length < tbCount) {
        scratch.tbOrder = new Int32Array(tbCount);
        scratch.tbMinA = new Float64Array(tbCount);
        scratch.tbMaxA = new Float64Array(tbCount);
        scratch.tbPrefixMax = new Float64Array(tbCount);
      }
      const order = scratch.tbOrder.subarray(0, tbCount);
      const tbMinA = scratch.tbMinA, tbMaxA = scratch.tbMaxA, tbPrefixMax = scratch.tbPrefixMax;
      const tbBoxes = scratch.tbBuf.boxes, tbOffs = scratch.tbBuf.offs;
      const taBoxes = scratch.taBuf.boxes, taOffs = scratch.taBuf.offs;
      const dataA = GA.data, dataB = GB.data;
      for (let j = 0; j < tbCount; j++) order[j] = j;
      order.sort((i, j) => tbBoxes[i * 6 + axis] - tbBoxes[j * 6 + axis]);
      let runMax = -Infinity;
      for (let k = 0; k < tbCount; k++) {
        const b6 = order[k] * 6;
        tbMinA[k] = tbBoxes[b6 + axis];
        const mx = tbBoxes[b6 + 3 + axis];
        tbMaxA[k] = mx;
        if (mx > runMax) runMax = mx;
        tbPrefixMax[k] = runMax;
      }
      const hits: number[] = [];
      const crossingsBuf: Point[] = [];
      for (let ia = 0; ia < taCount; ia++) {
        const a6 = ia * 6;
        const aMin0 = taBoxes[a6] - tol, aMax0 = taBoxes[a6 + 3] + tol;
        const aMin1 = taBoxes[a6 + 1] - tol, aMax1 = taBoxes[a6 + 4] + tol;
        const aMin2 = taBoxes[a6 + 2] - tol, aMax2 = taBoxes[a6 + 5] + tol;
        const loLim = taBoxes[a6 + axis] - tol, hiLim = taBoxes[a6 + 3 + axis] + tol;
        // Binary search upper bound: largest k with tbMinA[k] <= hiLim
        let lo = 0, hi = tbCount;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (tbMinA[mid] <= hiLim) lo = mid + 1; else hi = mid; }
        hits.length = 0;
        for (let k = lo - 1; k >= 0; k--) {
          if (tbPrefixMax[k] < loLim) break;
          if (tbMaxA[k] < loLim) continue;
          const orig = order[k], b6 = orig * 6;
          if (tbBoxes[b6 + 3] < aMin0 || tbBoxes[b6] > aMax0 || tbBoxes[b6 + 4] < aMin1 || tbBoxes[b6 + 1] > aMax1 || tbBoxes[b6 + 5] < aMin2 || tbBoxes[b6 + 2] > aMax2) continue;
          hits.push(orig);
        }
        if (!hits.length) continue;
        if (hits.length > 1) hits.sort((x, y) => x - y);
        const a3 = ia * 3, ao0 = taOffs[a3], ao1 = taOffs[a3 + 1], ao2 = taOffs[a3 + 2];
        const a0x = dataA[ao0 + 2], a0y = dataA[ao0 + 3], a0z = dataA[ao0 + 4];
        const a1x = dataA[ao1 + 2], a1y = dataA[ao1 + 3], a1z = dataA[ao1 + 4];
        const a2x = dataA[ao2 + 2], a2y = dataA[ao2 + 3], a2z = dataA[ao2 + 4];
        const au0 = a1x - a0x, au1 = a1y - a0y, au2 = a1z - a0z;
        const av0 = a2x - a0x, av1 = a2y - a0y, av2 = a2z - a0z;
        const nax = au1 * av2 - au2 * av1, nay = au2 * av0 - au0 * av2, naz = au0 * av1 - au1 * av0;
        const naLen = Math.hypot(nax, nay, naz);
        let uaCache: XY | null = null;
        for (let hIdx = 0; hIdx < hits.length; hIdx++) {
          const b3 = hits[hIdx] * 3, bo0 = tbOffs[b3], bo1 = tbOffs[b3 + 1], bo2 = tbOffs[b3 + 2];
          // Facets nearly parallel are a tangency or one surface twice: no curve to trace there.
          const b0x = dataB[bo0 + 2], b0y = dataB[bo0 + 3], b0z = dataB[bo0 + 4];
          const b1x = dataB[bo1 + 2], b1y = dataB[bo1 + 3], b1z = dataB[bo1 + 4];
          const b2x = dataB[bo2 + 2], b2y = dataB[bo2 + 3], b2z = dataB[bo2 + 4];
          const bu0 = b1x - b0x, bu1 = b1y - b0y, bu2 = b1z - b0z;
          const bv0 = b2x - b0x, bv1 = b2y - b0y, bv2 = b2z - b0z;
          const nbx = bu1 * bv2 - bu2 * bv1, nby = bu2 * bv0 - bu0 * bv2, nbz = bu0 * bv1 - bu1 * bv0;
          const nbLen = Math.hypot(nbx, nby, nbz);
          if (Math.hypot(nay * nbz - naz * nby, naz * nbx - nax * nbz, nax * nby - nay * nbx) <= 1e-4 * naLen * nbLen) continue;
          triangleCrossingsScalar(a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z, crossingsBuf);
          if (crossingsBuf.length) {
            const ua = uaCache ?? (uaCache = [dataA[ao0], dataA[ao0 + 1]]);
            const ub: XY = [dataB[bo0], dataB[bo0 + 1]];
            for (let ci = 0; ci < crossingsBuf.length; ci++) raw.push({ x: crossingsBuf[ci], ua, ub });
          }
        }
      }
    }
  }
  // Adaptive local subdivision seeding (#1543): catch small sub-cell loops missed by the coarse grid.
  if (options.adaptiveSeeds) {
    const maxSubDepth = 4;
    type SdSample = { readonly uvQ: XY; readonly sd: number; readonly inQ: boolean };
    const subdivideForSeeds = (P: Patch, GP: FlatPatchGrid, Q: Patch, GQ: FlatPatchGrid, pIsA: boolean): void => {
      const qMin = GQ.min, qMax = GQ.max;
      let subCellsLeft = Math.max(4096, n * n * 12);
      const evalSd = (p: Point, qSeed: XY): SdSample => {
        const uvQ = project(Q, p, qSeed, scratch);
        const normD = scratch.normD;
        derivativesInto(Q, uvQ[0], uvQ[1], normD, scratch);
        const dux = normD[3], duy = normD[4], duz = normD[5];
        const dvx = normD[6], dvy = normD[7], dvz = normD[8];
        const nx = duy * dvz - duz * dvy;
        const ny = duz * dvx - dux * dvz;
        const nz = dux * dvy - duy * dvx;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        const sd = ((p[0] - normD[0]) * nx + (p[1] - normD[1]) * ny + (p[2] - normD[2]) * nz) / nLen;
        return { uvQ, sd, inQ: inside(Q, uvQ, 0.05) };
      };
      const probeCell = (
        u0: number, v0: number, u1: number, v1: number,
        p00: Point, p10: Point, p11: Point, p01: Point,
        depth: number,
        c00?: SdSample, c10?: SdSample, c11?: SdSample, c01?: SdSample,
      ): void => {
        if (subCellsLeft <= 0) return;
        const cMinX = Math.min(p00[0], p10[0], p11[0], p01[0]), cMaxX = Math.max(p00[0], p10[0], p11[0], p01[0]);
        const cMinY = Math.min(p00[1], p10[1], p11[1], p01[1]), cMaxY = Math.max(p00[1], p10[1], p11[1], p01[1]);
        const cMinZ = Math.min(p00[2], p10[2], p11[2], p01[2]), cMaxZ = Math.max(p00[2], p10[2], p11[2], p01[2]);
        const diag = Math.hypot(cMaxX - cMinX, cMaxY - cMinY, cMaxZ - cMinZ);
        const pad = Math.max(diag, tol);
        if (cMaxX + pad < qMin[0] || cMinX - pad > qMax[0] || cMaxY + pad < qMin[1] || cMinY - pad > qMax[1] || cMaxZ + pad < qMin[2] || cMinZ - pad > qMax[2]) return;
        subCellsLeft--;
        const um = 0.5 * (u0 + u1), vm = 0.5 * (v0 + v1);
        const pc = P.at([um, vm]);
        const qSeed = c00 ? c00.uvQ : nearestGridUV(GQ, pc);
        const sc = evalSd(pc, qSeed);
        const s00 = c00 ?? evalSd(p00, sc.uvQ);
        const s10 = c10 ?? evalSd(p10, sc.uvQ);
        const s11 = c11 ?? evalSd(p11, sc.uvQ);
        const s01 = c01 ?? evalSd(p01, sc.uvQ);
        const samples: { uvP: XY; p: Point; sd: number; uvQ: XY; inQ: boolean }[] = [
          { uvP: [u0, v0], p: p00, ...s00 },
          { uvP: [u1, v0], p: p10, ...s10 },
          { uvP: [u1, v1], p: p11, ...s11 },
          { uvP: [u0, v1], p: p01, ...s01 },
          { uvP: [um, vm], p: pc, ...sc },
        ];
        let posSample: typeof samples[number] | null = null, negSample: typeof samples[number] | null = null;
        let minAbsSd = Infinity;
        for (const sm of samples) {
          const a = Math.abs(sm.sd);
          if (a < minAbsSd) minAbsSd = a;
          if (sm.inQ) {
            if (sm.sd >= 0 && (!posSample || sm.sd < posSample.sd)) posSample = sm;
            if (sm.sd <= 0 && (!negSample || sm.sd > negSample.sd)) negSample = sm;
          }
        }
        if (posSample && negSample && posSample !== negSample) {
          const denom = posSample.sd - negSample.sd;
          const t = denom > 1e-15 ? posSample.sd / denom : 0.5;
          const xCross: Point = [
            posSample.p[0] + (negSample.p[0] - posSample.p[0]) * t,
            posSample.p[1] + (negSample.p[1] - posSample.p[1]) * t,
            posSample.p[2] + (negSample.p[2] - posSample.p[2]) * t,
          ];
          const uvP: XY = [
            posSample.uvP[0] + (negSample.uvP[0] - posSample.uvP[0]) * t,
            posSample.uvP[1] + (negSample.uvP[1] - posSample.uvP[1]) * t,
          ];
          const uvQ: XY = [
            posSample.uvQ[0] + (negSample.uvQ[0] - posSample.uvQ[0]) * t,
            posSample.uvQ[1] + (negSample.uvQ[1] - posSample.uvQ[1]) * t,
          ];
          raw.push(pIsA ? { x: xCross, ua: uvP, ub: uvQ } : { x: xCross, ua: uvQ, ub: uvP });
          return;
        }
        if (depth >= maxSubDepth || minAbsSd > 2 * pad || subCellsLeft <= 0) return;
        const avgCorner: Point = [
          0.25 * (p00[0] + p10[0] + p11[0] + p01[0]),
          0.25 * (p00[1] + p10[1] + p11[1] + p01[1]),
          0.25 * (p00[2] + p10[2] + p11[2] + p01[2]),
        ];
        const flatness = len(sub(pc, avgCorner));
        if (depth >= 1 && flatness <= 1e-4 * pad) return;
        const pm0 = P.at([um, v0]), pm1 = P.at([um, v1]), p0m = P.at([u0, vm]), p1m = P.at([u1, vm]);
        const sm0 = evalSd(pm0, sc.uvQ), sm1 = evalSd(pm1, sc.uvQ), s0m = evalSd(p0m, sc.uvQ), s1m = evalSd(p1m, sc.uvQ);
        probeCell(u0, v0, um, vm, p00, pm0, pc, p0m, depth + 1, s00, sm0, sc, s0m);
        probeCell(um, v0, u1, vm, pm0, p10, p1m, pc, depth + 1, sm0, s10, s1m, sc);
        probeCell(um, vm, u1, v1, pc, p1m, p11, pm1, depth + 1, sc, s1m, s11, sm1);
        probeCell(u0, vm, um, v1, p0m, pc, pm1, p01, depth + 1, s0m, sc, sm1, s01);
      };
      const data = GP.data, stride = (n + 1) * 5;
      for (let i = 0; i < n; i++) {
        const row0 = i * stride, row1 = row0 + stride;
        for (let j = 0; j < n; j++) {
          const c00 = row0 + j * 5, c10 = row1 + j * 5, c11 = c10 + 5, c01 = c00 + 5;
          probeCell(
            data[c00], data[c00 + 1], data[c11], data[c11 + 1],
            [data[c00 + 2], data[c00 + 3], data[c00 + 4]],
            [data[c10 + 2], data[c10 + 3], data[c10 + 4]],
            [data[c11 + 2], data[c11 + 3], data[c11 + 4]],
            [data[c01 + 2], data[c01 + 3], data[c01 + 4]],
            0,
          );
        }
      }
    };
    subdivideForSeeds(A, GA, B, GB, true);
    subdivideForSeeds(B, GB, A, GA, false);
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
        const t = dd > 0 ? clamp(((xx - px) * dx + (xy - py) * dy + (xz - pz) * dz) / dd, 0, 1) : 0;
        return Math.hypot(px + dx * t - xx, py + dy * t - xy, pz + dz * t - xz) <= r;
      })) return true;
    }
    return false;
  };
  const covered = (x: Point) => near(x, h);
  // Explicit seeds (neighbor cut endpoints) may sit slightly off a marched chord by its sagitta (~0.02–0.05 * segLen),
  // whereas an uncovered branch starting 0.05+ mm past an open chain end must NOT be suppressed by `near`'s 2*h vertex ball (#5158).
  const coveredExplicit = (x: Point): boolean => {
    const endTol = Math.min(h, Math.max(4 * tol, 1e-2 * h));
    const searchR = Math.min(h, Math.max(endTol, 0.1 * h));
    const xx = x[0], xy = x[1], xz = x[2];
    for (let ci = 0; ci < chains.length; ci++) {
      const pts = chains[ci].points;
      if (chainBvhs[ci].queryPointAny(xx, xy, xz, searchR + h, i => {
        const p = pts[i], q = pts[i + 1];
        const px = p[0], py = p[1], pz = p[2];
        if (!q) return Math.hypot(px - xx, py - xy, pz - xz) <= endTol;
        const dx = q[0] - px, dy = q[1] - py, dz = q[2] - pz;
        const dd = dx * dx + dy * dy + dz * dz;
        const t = dd > 0 ? clamp(((xx - px) * dx + (xy - py) * dy + (xz - pz) * dz) / dd, 0, 1) : 0;
        const d = Math.hypot(px + dx * t - xx, py + dy * t - xy, pz + dz * t - xz);
        if (t > 0 && t < 1) return d <= Math.min(h, Math.max(4 * tol, 0.1 * Math.sqrt(dd)));
        return d <= endTol;
      })) return true;
    }
    return false;
  };
  // Given points first: each from the nearest grid point of either patch.
  for (const { hit: initial, explicit } of generatePatchIntersectionSeeds(A, B, GA, GB, options.seeds, raw, h, tol, scratch, withinTolerance, near, options.skipNear)) {
    const isCovered = explicit ? coveredExplicit : covered;
    if (isCovered(initial.x) || options.skip?.(initial.x)) continue;
    let seed = initial;
    // Tangent contact (normals within about 0.006°, above the differencing noise at a domain edge): not traced.
    if (len(cross(normalOf(A, seed.pa, scratch), normalOf(B, seed.pb, scratch))) < 1e-4) continue;
    if (!strictlyInside(seed)) {
      // Seeds alone admit the existing 1e-9 UV slack. Marching needs a strict inside start:
      // recover the actual boundary from a corrected inside point, rather than clamping UV or dropping the seed.
      const tangent = unitCross(normalOf(A, seed.pa, scratch), normalOf(B, seed.pb, scratch));
      let recovered: Hit | null = null, passesBy = true;
      const minSubStep = Math.max(4 * tol, h / 4096);
      for (const sign of [1, -1]) {
        const t = scale(tangent, sign);
        let sideTailOnCurve = false;
        for (let tries = 0, step = h; tries < 14 && (tries < 6 || step >= minSubStep); tries++, step /= 2) {
          spend();
          const guess = addScaled(seed.x, t, step), r = onBoth(A, B, project(A, guess, seed.pa, scratch), project(B, guess, seed.pb, scratch), scratch, { o: guess, n: t });
          const onCurve = !!r && withinTolerance(r) && onPredictionPlane(r, guess, t) && len(sub(r.x, guess)) < step && dotSub(r.x, seed.x, t) > 0;
          if (onCurve && strictlyInside(r)) { recovered = boundary(r, seed, t, true); break; }
          sideTailOnCurve = onCurve;
        }
        if (recovered) break;
        if (!sideTailOnCurve) passesBy = false;
      }
      // Every step both ways, down to 1/32 of one, corrected onto the curve and outside a box: the curve crosses the boxes
      // at the seed alone (through a corner of a domain, a fillet's wall at a boss's upright edge) and has no piece here.
      // (A correction that failed is no evidence of that: refused as before.)
      if (!recovered && passesBy) continue;
      if (!recovered) throw new SurfaceIntersectionError('boundary bracket has no inside starting point');
      seed = recovered;
      if (isCovered(seed.x) || options.skip?.(seed.x)) continue;
    }
    const march = (dir: 1 | -1) => {
      const pts: Point[] = [seed.x], tans: Point[] = [], uvA: XY[] = [seed.pa], uvB: XY[] = [seed.pb], touched: Point[] = [];
      const trail = new SpatialHash3(h);
      let indexed = 1;
      let closed = false, k = 0, stalled = false;
      let curStep = h;
      const minAdaptStep = 0.2 * h, maxAdaptStep = 2.5 * h;
      const minMarchSubStep = Math.max(4 * tol, h / 4096);
      const finishAtBoundary = (pa: XY, pb: XY, x: Point, tDir: Point): boolean => {
        const end = finishTangentBoundary(A, B, pa, pb, x, tDir, h, tol, scratch);
        if (!end) return false;
        if (len(sub(end.x, x)) > tol) { pts.push(end.x); uvA.push(end.pa); uvB.push(end.pb); tans.push(end.tan); }
        else if (pts.length > 1) { pts[pts.length - 1] = end.x; uvA[uvA.length - 1] = end.pa; uvB[uvB.length - 1] = end.pb; tans[tans.length - 1] = end.tan; }
        return true;
      };
      for (; k < maxSteps; k++) {
        spend();
        const pa = uvA[uvA.length - 1], pb = uvB[uvB.length - 1], x = pts[pts.length - 1];
        const nA0 = normalOf(A, pa, scratch), nB0 = normalOf(B, pb, scratch), c = cross(nA0, nB0);
        // The surfaces turn tangent: finish onto any patch boundary right ahead along the curve, else end here.
        if (len(c) < 1e-4) {
          if (tans.length > 0) {
            const tEnd = tangentAtEndpoint(A, B, pa, pb, tans[tans.length - 1], scratch);
            tans.push(tEnd);
            finishAtBoundary(pa, pb, x, tEnd);
          }
          break;
        }
        // (Along the march's own direction: through a point where the surfaces touch — a cylinder inside a ball, tangent
        // to it where their curve crosses itself — n₁ × n₂ passes through zero and turns its sign, and the march turned
        // back there, to and fro across the point. Turned back means its step lands by the point before; round the tight
        // end of a slender loop — a spring's ground plane along its wire — the tangent turns as far between two steps and
        // goes on. L4 fuzz 110, D238.)
        let sign = dir, t = scale(unit(c), sign);
        if (pts.length > 1 && dot(t, tans[tans.length - 1]) < 0 && len(sub(addScaled(x, t, h), pts[pts.length - 2])) < 0.5 * h) { sign = -sign as 1 | -1; t = neg(t); touched.push(x); }
        tans.push(t);
        // Predictor, then corrector on both surfaces and the plane through the prediction normal to t.
        // (`taken`: the step that found the point. The loop's update halves `step` once more after it, and the tests below
        // compared with that half: a closed curve passing its start between 0.375 and 0.75 of a step away went round
        // again, traced twice. L4 fuzz 119, D236.)
        let step = options.adaptiveStep ? curStep : h, taken = step, next: ReturnType<typeof onBoth> = null;
        for (let tries = 0; tries < 14 && (tries < 6 || step >= minMarchSubStep) && !next; tries++, step /= 2) {
          const guess = addScaled(x, t, step);
          const r = onBoth(A, B, project(A, guess, pa, scratch), project(B, guess, pb, scratch), scratch, { o: guess, n: t });
          if (!r || !(len(sub(r.x, guess)) < step) || !withinTolerance(r)) continue;
          // Do not bridge a singular C0 cusp where a surface normal flips abruptly (e.g. stepping past a cone apex),
          // while allowing smooth tight bends (e.g. springs and helical gears) to march normally.
          const nA1 = normalOf(A, r.pa, scratch), nB1 = normalOf(B, r.pb, scratch);
          const rc = cross(nA1, nB1);
          const rcLen = len(rc);
          if (dot(nA0, nA1) < 0.5 || dot(nB0, nB1) < 0.5) {
            if (rcLen >= 1e-4 && Math.abs(dot(unit(rc), t)) < 0.7) continue;
          }
          // Halve step near tight U-turns and near-tangent saddles so a large predictor never
          // jumps across a narrow gap onto an adjacent branch or reverses direction.
          if (rcLen >= 1e-4 && step > 2 * minMarchSubStep && dot(scale(unit(rc), sign), t) < 0.7) continue;
          next = r; taken = step;
        }
        // No step down to 1/32 corrects onto both surfaces: the chain ends at its last point, each of which is on both
        // (checked below). Its loose end is the stitch's to close or refuse (a pipe tee's fillet tool where the ball goes
        // over onto the branch's rim, R10.4b: the march from the other side meets it there).
        if (len(c) < 5e-3 && (!next || (strictlyInside(next) && len(sub(next.x, x)) < 0.25 * h && dotSub(next.x, x, t) < 0.7 * len(sub(next.x, x))))) {
          if (finishAtBoundary(pa, pb, x, t)) break;
        }
        // (A clearly transversal start, strictly inside both patches, where no corrected step at all lands on the curve:
        // the march gave up on a real crossing. Recorded so that a seed lost both ways stops the Boolean rather than
        // dropping that piece of the intersection unseen. SolidCraft #30691.)
        if (!next && k === 0 && len(c) >= 5e-3) stalled = true;
        if (!next) break;
        // Check whether the smooth curve arched briefly outside either patch's domain box and
        // re-entered within this step (even if the step exited the *other* patch's box after re-entry).
        {
          const rcNext = cross(normalOf(A, next.pa, scratch), normalOf(B, next.pb, scratch));
          if (len(rcNext) >= 1e-4) {
            const t1 = scale(unit(rcNext), sign);
            if (dot(t, t1) > 0) {
              const excursion = findBoxExcursion(A, B, { pa, pb, x }, next, t, t1, scratch, withinTolerance, strictlyInside);
              if (excursion) next = excursion;
            }
          }
        }
        // Leaving a box: cut the step at the box edge (bisection on the fraction of the step).
        if (!strictlyInside(next)) {
          let last: Hit = boundary({ pa, pb, x }, next, t), endTan: Point | null = null;
          if (len(cross(normalOf(A, last.pa, scratch), normalOf(B, last.pb, scratch))) < 1e-3) {
            const r = touchOnSide(last, next);
            if (r) { last = r; endTan = tangentAtEndpoint(A, B, r.pa, r.pb, t, scratch); }
          }
          if (!endTan && len(cross(normalOf(A, last.pa, scratch), normalOf(B, last.pb, scratch))) < 1e-4) {
            const fEnd = finishTangentBoundary(A, B, last.pa, last.pb, last.x, t, h, tol, scratch);
            if (fEnd) { last = { pa: fEnd.pa, pb: fEnd.pb, x: fEnd.x }; endTan = fEnd.tan; }
          }
          if (!endTan) {
            const ext = extendGrazingBoundary(last, next, t);
            if (ext) last = ext;
          }
          // If bisection stalled strictly inside both patches (e.g. an oversized step jumped past a tight
          // curve end or sphere pole and linear chord Newton failed mid-domain), keep marching with a halved step.
          const cLast = cross(normalOf(A, last.pa, scratch), normalOf(B, last.pb, scratch));
          const onAnyBoxSide = (P: Patch, q: XY): boolean => {
            const [[u0, v0], [u1, v1]] = P.box;
            const m = Math.max(100 * tol, 1e-4);
            return q[0] <= u0 + m || q[0] >= u1 - m || q[1] <= v0 + m || q[1] >= v1 - m;
          };
          if (!endTan && len(cLast) >= 1e-4 && taken > 2 * minMarchSubStep && !onAnyBoxSide(A, last.pa) && !onAnyBoxSide(B, last.pb)) {
            const adv = len(sub(last.x, x)) > tol;
            if (adv) { pts.push(last.x); uvA.push(last.pa); uvB.push(last.pb); }
            curStep = Math.max(minMarchSubStep, taken * 0.5);
            if (adv || !options.adaptiveStep) {
              // Retry from `last` (or `x`) using halved step limit so the march tracks tight bends to the true edge.
              let subOk = false;
              for (let sTry = curStep; sTry >= minMarchSubStep && !subOk; sTry *= 0.5) {
                const lx = pts[pts.length - 1], lpa = uvA[uvA.length - 1], lpb = uvB[uvB.length - 1];
                const lc = cross(normalOf(A, lpa, scratch), normalOf(B, lpb, scratch));
                if (len(lc) < 1e-4) break;
                const lt = scale(unit(lc), sign);
                const lg = addScaled(lx, lt, sTry);
                const lr = onBoth(A, B, project(A, lg, lpa, scratch), project(B, lg, lpb, scratch), scratch, { o: lg, n: lt });
                if (lr && withinTolerance(lr) && len(sub(lr.x, lg)) < sTry && strictlyInside(lr) && dotSub(lr.x, lx, lt) > 0) {
                  if (adv) tans.push(lt);
                  pts.push(lr.x); uvA.push(lr.pa); uvB.push(lr.pb);
                  curStep = sTry;
                  subOk = true;
                }
              }
              if (subOk) continue;
            }
            if (adv) { pts.pop(); uvA.pop(); uvB.pop(); }
          }
          // The end lies exactly on the edge: a point closer than the step tolerance replaces the last one. (At a touch the
          // normals' cross has no direction: resolve onto the shared tangent plane.)
          const resolvedTan = endTan ?? (len(cLast) >= 1e-3 ? scale(unit(cLast), sign) : tangentAtEndpoint(A, B, last.pa, last.pb, t, scratch));
          if (len(sub(last.x, x)) > tol) { pts.push(last.x); uvA.push(last.pa); uvB.push(last.pb); tans.push(resolvedTan); }
          else if (last.x !== x) { pts[pts.length - 1] = last.x; uvA[uvA.length - 1] = last.pa; uvB[uvB.length - 1] = last.pb; tans[tans.length - 1] = resolvedTan; }
          break;
        }
        // Closing on the start.
        if (k > 3 && len(sub(next.x, pts[0])) < taken * 0.75 && dotSub(pts[0], x, t) > 0) { closed = true; break; }
        // Running back over itself (circling a tangency): the curve ends there.
        if (k > 8) {
          while (indexed < pts.length - 8) { const pt = pts[indexed]; trail.insert(pt[0], pt[1], pt[2], indexed); indexed++; }
          const backR = taken * 0.5, nx = next.x;
          if (trail.queryRadiusAny(nx[0], nx[1], nx[2], backR, i => len(sub(nx, pts[i])) < backR)) break;
        }
        pts.push(next.x); uvA.push(next.pa); uvB.push(next.pb);
        if (options.adaptiveStep) {
          const cNext = cross(normalOf(A, next.pa, scratch), normalOf(B, next.pb, scratch));
          if (len(cNext) >= 1e-4) {
            const cosTurn = Math.min(1, Math.abs(dot(unit(cNext), t)));
            const dTheta = Math.acos(cosTurn);
            if (dTheta < 0.08) curStep = Math.min(maxAdaptStep, taken * 1.4);
            else if (dTheta > 0.16) curStep = Math.max(minAdaptStep, taken * 0.65);
            else curStep = taken;
          }
        }
      }
      if (k === maxSteps) throw new SurfaceIntersectionError('maximum marching steps reached before completion');
      for (let i = 0; i < pts.length; i++) if (!withinTolerance({ pa: uvA[i], pb: uvB[i], x: pts[i] })) {
        throw new SurfaceIntersectionError('chain point does not satisfy the intersection tolerance');
      }
      if (tans.length < pts.length) tans.push(tans[tans.length - 1] ?? [1, 0, 0]);
      return { pts, tans, closed, uvA, uvB, touched, stalled };
    };
    const fwd = march(1);
    if (fwd.closed) { addChain({ points: fwd.pts, tangents: fwd.tans, closed: true, uvA: fwd.uvA, uvB: fwd.uvB, ...(fwd.touched.length ? { touches: fwd.touched } : {}) }); continue; }
    const back = march(-1), touches = [...back.touched, ...fwd.touched];
    // When `seed` lies within `tol` of a patch boundary, `march(-1)` snaps `back.pts[0]` onto the exact
    // boundary in-place (`back.pts.length === 1`). Carry that snapped boundary endpoint into the merged
    // chain instead of discarding it via `back.pts.slice(1)` (#4615).
    const backSnapped = back.pts.length === 1 && back.pts[0] !== seed.x;
    const bothSnapped = backSnapped && fwd.pts.length === 1 && fwd.pts[0] !== seed.x;
    const fwdPts = backSnapped && fwd.pts.length > 1 ? [back.pts[0], ...fwd.pts.slice(1)] : fwd.pts;
    const fwdTans = backSnapped && fwd.pts.length > 1 ? [neg(back.tans[0]), ...fwd.tans.slice(1)] : fwd.tans;
    const fwdUvA = backSnapped && fwd.pts.length > 1 ? [back.uvA[0], ...fwd.uvA.slice(1)] : fwd.uvA;
    const fwdUvB = backSnapped && fwd.pts.length > 1 ? [back.uvB[0], ...fwd.uvB.slice(1)] : fwd.uvB;
    const points = bothSnapped ? [back.pts[0], fwd.pts[0]] : [...back.pts.slice(1).reverse(), ...fwdPts];
    const tangents = bothSnapped ? [neg(back.tans[0]), fwd.tans[0]] : [...back.tans.slice(1).reverse().map(t => neg(t)), ...fwdTans];
    const mergedUvA = bothSnapped ? [back.uvA[0], fwd.uvA[0]] : [...back.uvA.slice(1).reverse(), ...fwdUvA];
    const mergedUvB = bothSnapped ? [back.uvB[0], fwd.uvB[0]] : [...back.uvB.slice(1).reverse(), ...fwdUvB];
    if (points.length < 2 && fwd.stalled && back.stalled && strictlyInside(seed)) {
      throw new SurfaceIntersectionError('a transversal crossing could not be traced in either direction');
    }
    if (points.length >= 2) addChain({ points, tangents, closed: false, uvA: mergedUvA, uvB: mergedUvB, ...(touches.length ? { touches } : {}) });
  }
  return chains;
  } finally {
    releaseMarchScratch(scratch);
  }
}

export interface ChainHermiteData {
  readonly pts: readonly Point[];
  readonly tans: readonly Point[];
  readonly s: readonly number[];
  readonly L: number;
}
const _chainHermiteData = new WeakMap<(t: number) => Point, ChainHermiteData>();
export function chainCurveHermiteData(fn: (t: number) => Point): ChainHermiteData | undefined {
  return _chainHermiteData.get(fn);
}

/**
 * A chain as a C¹ curve on t ∈ [0, 1] (cubic Hermite between consecutive points, by chord length).
 * With the two patches, every chain step is first subdivided in four by points corrected onto both
 * surfaces (in the plane normal to the curve), with their tangents, and any sub-interval whose
 * Hermite midpoint deviates past the linear modeling tolerance is adaptively refined onto both
 * surfaces (e.g. near an involute's base circle where curvature spikes).
 */
export function chainCurve(chain: IntersectionChain, on?: { readonly A: Patch; readonly B: Patch }): (t: number) => Point {
  const close = <T>(xs: readonly T[]) => chain.closed ? [...xs, xs[0]] : [...xs];
  let pts = close(chain.points), tans = close(chain.tangents);
  const hermite = (P: Point[], T: Point[], i: number, d: number, u: number): { x: Point; dx: Point } => {
    const u2 = u * u, u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = -2 * u3 + 3 * u2, h11 = u3 - u2;
    const g00 = 6 * u2 - 6 * u, g10 = 3 * u2 - 4 * u + 1, g01 = -6 * u2 + 6 * u, g11 = 3 * u2 - 2 * u;
    return { x: add(addScaled(scale(P[i], h00), T[i], h10 * d), addScaled(scale(P[i + 1], h01), T[i + 1], h11 * d)),
      dx: add(addScaled(scale(P[i], g00 / d), T[i], g10), addScaled(scale(P[i + 1], g01 / d), T[i + 1], g11)) };
  };
  if (on) {
    const scratch = acquireMarchScratch();
    try {
    let modelScale = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      modelScale = Math.max(modelScale, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
    }
    const fitTol = 10 * linearToleranceMM(modelScale);
    const inPatch = (P: Patch, p: XY): boolean => {
      const [[u0, v0], [u1, v1]] = P.box;
      const su = Math.min(fitTol, 1e-6 * Math.max(1, u1 - u0));
      const sv = Math.min(fitTol, 1e-6 * Math.max(1, v1 - v0));
      return p[0] >= u0 - su && p[0] <= u1 + su && p[1] >= v0 - sv && p[1] <= v1 + sv;
    };
    // Require true surface convergence (|A(pa) - B(pb)| <= fitTol) and strict domain containment so
    // unconverged Newton midpoints or excursions onto a patch's tangent-plane extension (e.g. past
    // a sphere pole, #5122) are never spliced into the Hermite chain.
    const validHit = (r: { pa: XY; pb: XY; x: Point } | null, ref: Point, maxDisp: number): r is { pa: XY; pb: XY; x: Point } =>
      r !== null
      && len(sub(r.x, ref)) < maxDisp
      && inPatch(on.A, r.pa)
      && inPatch(on.B, r.pb)
      && len(sub(on.A.at(r.pa), on.B.at(r.pb))) <= fitTol;
    const uvA = close(chain.uvA), uvB = close(chain.uvB), P: Point[] = [pts[0]], T: Point[] = [tans[0]];
    const refine = (x0: Point, t0: Point, a0: XY, b0: XY, x1: Point, t1: Point, a1: XY, b1: XY, depth: number): void => {
      const d = len(sub(x1, x0));
      if (d <= fitTol || depth >= 8) { P.push(x1); T.push(t1); return; }
      const turn = dot(t0, t1);
      const { x, dx } = hermite([x0, x1], [t0, t1], 0, d, 0.5);
      const dir = unit(dx);
      if (turn > 0.999999 && len(sub(dir, t0)) < 1e-4) { P.push(x1); T.push(t1); return; }
      const seedA: XY = [(a0[0] + a1[0]) * 0.5, (a0[1] + a1[1]) * 0.5];
      const seedB: XY = [(b0[0] + b1[0]) * 0.5, (b0[1] + b1[1]) * 0.5];
      const projA = project(on.A, x, seedA, scratch);
      const projB = project(on.B, x, seedB, scratch);
      let r = onBoth(on.A, on.B, projA, projB, scratch, { o: x, n: dir });
      if (!validHit(r, x, d * 0.5)) {
        r = onBoth(on.A, on.B, project(on.A, x, a0, scratch), project(on.B, x, b0, scratch), scratch, { o: x, n: dir });
      }
      if (!validHit(r, x, d * 0.5)) {
        r = onBoth(on.A, on.B, project(on.A, x, a1, scratch), project(on.B, x, b1, scratch), scratch, { o: x, n: dir });
      }
      if (validHit(r, x, d * 0.5)) {
        const c = cross(normalOf(on.A, r.pa, scratch), normalOf(on.B, r.pb, scratch));
        const cl = len(c);
        const tolNow = depth === 0 ? 3 * fitTol : fitTol;
        let needRefine = len(sub(r.x, x)) > tolNow && cl > 0.05;
        // Near a saddle (e.g. torus inner equator, #4994) |nA x nB| drops below 0.05; only refine
        // when the Hermite midpoint itself actually deviates off either surface (not mere tangential
        // drift along a grazing fillet contact) and r.x stays cleanly between endpoints on both surfaces.
        if (!needRefine && cl > 1e-3 && cl <= 0.05 && len(sub(r.x, x)) > tolNow) {
          const surfDev = Math.max(len(sub(x, on.A.at(projA))), len(sub(x, on.B.at(projB))));
          const chord = sub(x1, x0);
          if (
            surfDev > tolNow
            && dotSub(r.x, x0, chord) > 0
            && dotSub(x1, r.x, chord) > 0
          ) {
            needRefine = true;
          }
        }
        if (needRefine) {
          const rt = div3(c, cl);
          if (cl > 0.05 || Math.abs(dot(rt, dir)) > 0.5) {
            const tMid = dot(rt, dir) < 0 ? neg(rt) : rt;
            refine(x0, t0, a0, b0, r.x, tMid, r.pa, r.pb, depth + 1);
            refine(r.x, tMid, r.pa, r.pb, x1, t1, a1, b1, depth + 1);
            return;
          }
        }
      }
      P.push(x1); T.push(t1);
    };
    for (let i = 0; i + 1 < pts.length; i++) {
      const d = len(sub(pts[i + 1], pts[i])) || 1;
      const subs: { x: Point; t: Point; a: XY; b: XY }[] = [{ x: pts[i], t: tans[i], a: uvA[i], b: uvB[i] }];
      for (let j = 1; j < 4; j++) {
        const { x, dx } = hermite(pts, tans, i, d, j / 4), k = j < 2 ? i : i + 1, alt = j < 2 ? i + 1 : i, dir = unit(dx);
        let r = onBoth(on.A, on.B, project(on.A, x, uvA[k], scratch), project(on.B, x, uvB[k], scratch), scratch, { o: x, n: dir });
        if (!validHit(r, x, d / 4)) {
          r = onBoth(on.A, on.B, project(on.A, x, uvA[alt], scratch), project(on.B, x, uvB[alt], scratch), scratch, { o: x, n: dir });
        }
        if (validHit(r, x, d / 4)) {
          subs.push({ x: r.x, t: tangentAtEndpoint(on.A, on.B, r.pa, r.pb, dir, scratch, 1e-4), a: r.pa, b: r.pb });
        }
      }
      subs.push({ x: pts[i + 1], t: tans[i + 1], a: uvA[i + 1], b: uvB[i + 1] });
      for (let sIdx = 0; sIdx + 1 < subs.length; sIdx++) {
        const a = subs[sIdx], b = subs[sIdx + 1];
        refine(a.x, a.t, a.a, a.b, b.x, b.t, b.a, b.b, 0);
      }
    }
    pts = P; tans = T;
    } finally {
      releaseMarchScratch(scratch);
    }
  }
  const s = [0]; for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + len(sub(pts[i], pts[i - 1])));
  const L = s[s.length - 1] || 1;
  const evalInto = (t: number, out: Float64Array | number[]): void => {
    const target = clamp(t, 0, 1) * L;
    let i = 0, hi = pts.length - 2;
    while (i < hi) { const m = (i + hi + 1) >> 1; if (s[m] <= target) i = m; else hi = m - 1; }
    const d = s[i + 1] - s[i] || 1;
    const u = (target - s[i]) / d, u2 = u * u, u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1, h10 = (u3 - 2 * u2 + u) * d, h01 = -2 * u3 + 3 * u2, h11 = (u3 - u2) * d;
    const p0 = pts[i], p1 = pts[i + 1], t0 = tans[i], t1 = tans[i + 1];
    out[0] = p0[0] * h00 + t0[0] * h10 + p1[0] * h01 + t1[0] * h11;
    out[1] = p0[1] * h00 + t0[1] * h10 + p1[1] * h01 + t1[1] * h11;
    out[2] = p0[2] * h00 + t0[2] * h10 + p1[2] * h01 + t1[2] * h11;
  };
  const fn = ((t: number): Point => {
    const out: Point = [0, 0, 0];
    evalInto(t, out);
    return out;
  }) as ((t: number) => Point) & { into?: (t: number, out: Float64Array | number[]) => void };
  fn.into = evalInto;
  _chainHermiteData.set(fn, { pts, tans, s, L });
  return fn;
}

/** Evaluate a 3D rational or non-rational NURBS curve at parameter `u`. */
export function evaluateNurbs3(c: NurbsCurve3, u: number): Point {
  const p = c.degree;
  const U = c.knots;
  const P = c.controlPoints;
  const W = c.weights;
  const n = P.length - 1;
  const span = findSpan(n, p, u, U);
  const N = basisFuns(span, u, p, U);
  let wx = 0, wy = 0, wz = 0, wSum = 0;
  for (let j = 0; j <= p; j++) {
    const idx = span - p + j;
    const weight = W ? W[idx] : 1;
    const nw = N[j] * weight;
    wx += nw * P[idx][0];
    wy += nw * P[idx][1];
    wz += nw * P[idx][2];
    wSum += nw;
  }
  return [wx / wSum, wy / wSum, wz / wSum];
}

function interpolateCubicClamped3D(
  points: readonly Point[],
  params: readonly number[],
  d0: Point,
  d1: Point,
): { degree: 3; knots: number[]; controlPoints: Point[]; weights: number[] } {
  return interpolateCubicClampedND(
    points, params, d0, d1, 3,
    () => { throw new SurfaceIntersectionError('synchronized curve fitting requires at least 2 points'); },
    () => { throw new SurfaceIntersectionError('singular 3D spline interpolation matrix'); },
  ) as { degree: 3; knots: number[]; controlPoints: Point[]; weights: number[] };
}

function projectTangentToUV(P: Patch, uv: XY, tangent3D: Point, fallback: XY, scratch: MarchScratch): XY {
  derivativesInto(P, uv[0], uv[1], scratch.projD, scratch);
  const dux = scratch.projD[3], duy = scratch.projD[4], duz = scratch.projD[5];
  const dvx = scratch.projD[6], dvy = scratch.projD[7], dvz = scratch.projD[8];
  const g11 = dux * dux + duy * duy + duz * duz;
  const g12 = dux * dvx + duy * dvy + duz * dvz;
  const g22 = dvx * dvx + dvy * dvy + dvz * dvz;
  const det = g11 * g22 - g12 * g12;
  if (!(Math.abs(det) > 1e-24)) return fallback;
  const r1 = tangent3D[0] * dux + tangent3D[1] * duy + tangent3D[2] * duz;
  const r2 = tangent3D[0] * dvx + tangent3D[1] * dvy + tangent3D[2] * dvz;
  const du = (r1 * g22 - r2 * g12) / det;
  const dv = (g11 * r2 - g12 * r1) / det;
  return Number.isFinite(du) && Number.isFinite(dv) ? [du, dv] : fallback;
}

function unwrapClosingUV(P: Patch, prevUV: XY, startUV: XY, tol: number): XY {
  const [[u0, v0], [u1, v1]] = P.box;
  const du = u1 - u0, dv = v1 - v0;
  const pRef = P.at(startUV);
  let best: XY = startUV;
  let bestDist = dist2(startUV, prevUV);
  for (const ku of [-1, 0, 1]) {
    for (const kv of [-1, 0, 1]) {
      if (ku === 0 && kv === 0) continue;
      const cand: XY = [startUV[0] + ku * du, startUV[1] + kv * dv];
      const dUV = dist2(cand, prevUV);
      if (dUV >= bestDist) continue;
      const pc = P.at(cand);
      if (len(sub(pc, pRef)) <= Math.max(tol, 1e-7)) {
        best = cand;
        bestDist = dUV;
      }
    }
  }
  return best;
}

/**
 * Fit a synchronized 3D cubic NURBS curve and both patch UV `NurbsCurve2` pcurves sharing the exact
 * same clamped knot vector, adaptively refining spans where `max(|C3D(t) - A(pA(t))|, |C3D(t) - B(pB(t))|)`
 * exceeds `tolerance`, and returning certification metadata (#1543).
 */
export function fitSynchronizedIntersectionCurve(
  chain: IntersectionChain,
  A: Patch,
  B: Patch,
  options: { readonly tolerance?: number; readonly maxRefinements?: number } = {},
): SynchronizedIntersectionCurve {
  if (chain.points.length < 2) {
    throw new SurfaceIntersectionError('synchronized curve fitting requires at least 2 chain points');
  }
  let modelScale = 0;
  for (let i = 0; i < chain.points.length; i++) {
    const p = chain.points[i];
    modelScale = Math.max(modelScale, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
  }
  const tol = options.tolerance ?? linearToleranceMM(modelScale);
  const maxRefinements = options.maxRefinements ?? 6;
  const scratch = acquireMarchScratch();
  try {
    const pts: Point[] = chain.points.map(p => clone3(p));
    const tans: Point[] = chain.tangents.map(t => unit(t));
    const uvA: XY[] = chain.uvA.map(q => [q[0], q[1]]);
    const uvB: XY[] = chain.uvB.map(q => [q[0], q[1]]);
    if (chain.closed) {
      const last = pts[pts.length - 1];
      if (len(sub(last, pts[0])) > 1e-12) {
        pts.push([pts[0][0], pts[0][1], pts[0][2]]);
        tans.push([tans[0][0], tans[0][1], tans[0][2]]);
        uvA.push(unwrapClosingUV(A, uvA[uvA.length - 1], uvA[0], tol));
        uvB.push(unwrapClosingUV(B, uvB[uvB.length - 1], uvB[0], tol));
      } else {
        // Ensure exact periodic continuity at the closing endpoint if already duplicated.
        uvA[uvA.length - 1] = unwrapClosingUV(A, uvA[uvA.length - 2], uvA[0], tol);
        uvB[uvB.length - 1] = unwrapClosingUV(B, uvB[uvB.length - 2], uvB[0], tol);
      }
    }

    const buildParams = (P: readonly Point[]): { params: number[]; totalLen: number } => {
      const cum = new Array<number>(P.length);
      cum[0] = 0;
      for (let i = 1; i < P.length; i++) {
        cum[i] = cum[i - 1] + Math.max(1e-12, len(sub(P[i], P[i - 1])));
      }
      const totalLen = cum[cum.length - 1] || 1;
      const params = cum.map(v => v / totalLen);
      params[0] = 0;
      params[params.length - 1] = 1;
      return { params, totalLen };
    };

    const fitAll = () => {
      const { params, totalLen } = buildParams(pts);
      const M = pts.length - 1;
      const d0_3d = scale(tans[0], totalLen);
      const d1_3d = scale(tans[M], totalLen);
      const dt0 = params[1] - params[0] || 1;
      const dt1 = params[M] - params[M - 1] || 1;
      const fbA0: XY = [(uvA[1][0] - uvA[0][0]) / dt0, (uvA[1][1] - uvA[0][1]) / dt0];
      const fbA1: XY = [(uvA[M][0] - uvA[M - 1][0]) / dt1, (uvA[M][1] - uvA[M - 1][1]) / dt1];
      const fbB0: XY = [(uvB[1][0] - uvB[0][0]) / dt0, (uvB[1][1] - uvB[0][1]) / dt0];
      const fbB1: XY = [(uvB[M][0] - uvB[M - 1][0]) / dt1, (uvB[M][1] - uvB[M - 1][1]) / dt1];
      const d0A = projectTangentToUV(A, uvA[0], d0_3d, fbA0, scratch);
      const d1A = projectTangentToUV(A, uvA[M], d1_3d, fbA1, scratch);
      const d0B = projectTangentToUV(B, uvB[0], d0_3d, fbB0, scratch);
      const d1B = projectTangentToUV(B, uvB[M], d1_3d, fbB1, scratch);
      const curve3d = interpolateCubicClamped3D(pts, params, d0_3d, d1_3d);
      const pcurveA = interpolateCubicClamped2D(uvA, params, d0A, d1A);
      const pcurveB = interpolateCubicClamped2D(uvB, params, d0B, d1B);
      return { params, curve3d, pcurveA, pcurveB };
    };

    let fitted = fitAll();
    let maxDevA = 0, maxDevB = 0, sampleCount = 0;

    for (let iter = 0; iter <= maxRefinements; iter++) {
      maxDevA = 0;
      maxDevB = 0;
      sampleCount = 0;
      const badSpans: { idx: number; tMid: number; p3: Point; pa: XY; pb: XY }[] = [];
      const { params, curve3d, pcurveA, pcurveB } = fitted;
      for (let i = 0; i + 1 < params.length; i++) {
        const u0 = params[i], u1 = params[i + 1];
        let spanBad = false;
        let worstT = 0.5 * (u0 + u1), worstErr = 0;
        let worstP3: Point = pts[i], worstPa: XY = uvA[i], worstPb: XY = uvB[i];
        for (const f of [0.25, 0.5, 0.75]) {
          const t = u0 + (u1 - u0) * f;
          const p3 = evaluateNurbs3(curve3d, t);
          const pa = evaluateNurbs2(pcurveA, t);
          const pb = evaluateNurbs2(pcurveB, t);
          const dA = len(sub(p3, A.at(pa)));
          const dB = len(sub(p3, B.at(pb)));
          if (dA > maxDevA) maxDevA = dA;
          if (dB > maxDevB) maxDevB = dB;
          sampleCount++;
          const err = dA > dB ? dA : dB;
          if (err > tol && err > worstErr) {
            spanBad = true;
            worstErr = err;
            worstT = t;
            worstP3 = p3;
            worstPa = pa;
            worstPb = pb;
          }
        }
        if (spanBad) badSpans.push({ idx: i, tMid: worstT, p3: worstP3, pa: worstPa, pb: worstPb });
      }
      if (!badSpans.length || iter === maxRefinements || pts.length >= 512) break;
      let inserted = 0;
      for (let b = badSpans.length - 1; b >= 0; b--) {
        const sp = badSpans[b];
        const dir = dir3(pts[sp.idx + 1], pts[sp.idx]);
        const r = onBoth(A, B, project(A, sp.p3, sp.pa, scratch), project(B, sp.p3, sp.pb, scratch), scratch, { o: sp.p3, n: dir });
        if (!r) continue;
        // Guard against duplicate or collapsed insertion
        if (len(sub(r.x, pts[sp.idx])) <= 1e-10 || len(sub(r.x, pts[sp.idx + 1])) <= 1e-10) continue;
        const tMid = tangentAtEndpoint(A, B, r.pa, r.pb, dir, scratch, 1e-4);
        const alignedPa = unwrapClosingUV(A, uvA[sp.idx], r.pa, tol);
        const alignedPb = unwrapClosingUV(B, uvB[sp.idx], r.pb, tol);
        pts.splice(sp.idx + 1, 0, r.x);
        tans.splice(sp.idx + 1, 0, tMid);
        uvA.splice(sp.idx + 1, 0, alignedPa);
        uvB.splice(sp.idx + 1, 0, alignedPb);
        inserted++;
      }
      if (!inserted) break;
      fitted = fitAll();
    }

    const maxDeviation = Math.max(maxDevA, maxDevB);
    return {
      curve3d: fitted.curve3d,
      pcurveA: fitted.pcurveA,
      pcurveB: fitted.pcurveB,
      knots: fitted.curve3d.knots,
      closed: chain.closed,
      certification: {
        maxDeviation3dA: maxDevA,
        maxDeviation3dB: maxDevB,
        maxDeviation,
        tolerance: tol,
        certified: maxDeviation <= tol,
        sampleCount,
      },
    };
  } finally {
    releaseMarchScratch(scratch);
  }
}
