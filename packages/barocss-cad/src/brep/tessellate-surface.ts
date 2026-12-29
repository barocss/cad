import { BrepError, type Brep, brepGeometry, isForward } from './brep-core.js';
import { surfaceDomain, surfaceEvaluatorInto, surfaceD1Into } from '../core/math.js';
import type { Point, Surface, XY } from '../types.js';
import { sub, dist, dist2, clamp, clone3 } from '../core/vec3.js';
import { matchesMultiRingPolygonBoundary, matchesPolygonBoundary } from './brep-planar-boundary.js';
import { hasDisjointSimpleRings, triangulatePolygon } from './polygon-triangulate.js';
import { createEdgeAdjacency, shallowArcSagittaTol, type NativeMeshPreparationGuard } from './tessellate-edges.js';

// Reusable module-private scratch buffers for non-reentrant hot loops (newtonUV, invert, normalAt).
const _p0 = new Float64Array(3);
const _pa = new Float64Array(3);
const _pb = new Float64Array(3);
const _n0 = new Float64Array(3);
const _n1 = new Float64Array(3);
const _uvTmp = new Float64Array(2);

export function polesOf(S: Surface): { along: 0 | 1; at: number; point: Point }[] {
  const { u, v } = surfaceDomain(S), atInto = surfaceEvaluatorInto(S), out: { along: 0 | 1; at: number; point: Point }[] = [];
  let size = 0; for (const row of S.controlPoints) for (const p of row) size = Math.max(size, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
  const tol = 1e-12 * (size > 0 ? size : 1), fracs = [0, 0.3, 0.7, 1];
  for (const b of v) {
    atInto(u[0], b, _pa);
    const x0 = _pa[0], y0 = _pa[1], z0 = _pa[2];
    let ok = true;
    for (let k = 1; k < 4; k++) {
      atInto(u[0] + (u[1] - u[0]) * fracs[k], b, _p0);
      if (Math.hypot(_p0[0] - x0, _p0[1] - y0, _p0[2] - z0) > tol) { ok = false; break; }
    }
    if (ok) out.push({ along: 0, at: b, point: [x0, y0, z0] });
  }
  for (const a of u) {
    atInto(a, v[0], _pa);
    const x0 = _pa[0], y0 = _pa[1], z0 = _pa[2];
    let ok = true;
    for (let k = 1; k < 4; k++) {
      atInto(a, v[0] + (v[1] - v[0]) * fracs[k], _p0);
      if (Math.hypot(_p0[0] - x0, _p0[1] - y0, _p0[2] - z0) > tol) { ok = false; break; }
    }
    if (ok) out.push({ along: 1, at: a, point: [x0, y0, z0] });
  }
  return out;
}

/** A surface whose (u, v) → point map is usable for trimmed triangulation (regular but at its poles). */
export function isSmoothPatch(S: Surface): boolean {
  const { u, v } = surfaceDomain(S), poles = polesOf(S), atInto = surfaceEvaluatorInto(S);
  for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) {
    if (poles.some(q => q.along === 0 ? j === (q.at === v[0] ? 0 : 4) : i === (q.at === u[0] ? 0 : 4))) continue;
    const a = u[0] + (u[1] - u[0]) * i / 4, b = v[0] + (v[1] - v[0]) * j / 4, h = 1e-6;
    atInto(inward(a, u, h), b, _pa);
    atInto(a, b, _p0);
    atInto(a, inward(b, v, h), _pb);
    const dux = _pa[0] - _p0[0], duy = _pa[1] - _p0[1], duz = _pa[2] - _p0[2];
    const dvx = _pb[0] - _p0[0], dvy = _pb[1] - _p0[1], dvz = _pb[2] - _p0[2];
    const cx = duy * dvz - duz * dvy, cy = duz * dvx - dux * dvz, cz = dux * dvy - duy * dvx;
    const scale = Math.hypot(dux, duy, duz) + Math.hypot(dvx, dvy, dvz);
    if (Math.hypot(cx, cy, cz) <= 1e-14 * scale * scale) return false;
  }
  return true;
}

/**
 * A trimmed face on any smooth parametric surface: boundary samples (the shared edge samples) are
 * inverted to (u, v) by Newton's method, ear-clipped there (narrowest first, in a domain scaled to
 * arc length), and refined by longest-edge bisection until the surface normals across every interior
 * edge differ by at most one angular step. Boundary edges are never split.
 */
interface Inversion {
  readonly atInto: (u: number, v: number, out: Float64Array) => void;
  readonly d1Into: (u: number, v: number, out: Float64Array) => boolean;
  readonly U: readonly [number, number];
  readonly V: readonly [number, number];
  readonly seedCount: number;
  readonly seedU: Float64Array;
  readonly seedV: Float64Array;
  readonly seedP: Float64Array;
  readonly done: number;
}
/** Computes an exact Sterbenz-safe local origin for inverse evaluation, or null when no axis qualifies. */
function localOriginOf(S: Surface, rings: readonly (readonly Point[])[]): Point | null {
  let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
  for (const row of S.controlPoints) {
    for (const p of row) {
      if (p[0] < lx) lx = p[0]; if (p[0] > hx) hx = p[0];
      if (p[1] < ly) ly = p[1]; if (p[1] > hy) hy = p[1];
      if (p[2] < lz) lz = p[2]; if (p[2] > hz) hz = p[2];
    }
  }
  for (const ring of rings) {
    for (const p of ring) {
      if (p[0] < lx) lx = p[0]; if (p[0] > hx) hx = p[0];
      if (p[1] < ly) ly = p[1]; if (p[1] > hy) hy = p[1];
      if (p[2] < lz) lz = p[2]; if (p[2] > hz) hz = p[2];
    }
  }
  // Every coordinate and the midpoint are same-sign and within a factor two (Sterbenz).
  // Wide/cross-zero axes stay untouched; shifted native control points cannot grow in magnitude.
  const ox = (lx > 0 && hx <= 2 * lx) || (hx < 0 && -lx <= -2 * hx) ? lx + (hx - lx) / 2 : 0;
  const oy = (ly > 0 && hy <= 2 * ly) || (hy < 0 && -ly <= -2 * hy) ? ly + (hy - ly) / 2 : 0;
  const oz = (lz > 0 && hz <= 2 * lz) || (hz < 0 && -lz <= -2 * hz) ? lz + (hz - lz) / 2 : 0;
  return (ox === 0 && oy === 0 && oz === 0) ? null : [ox, oy, oz];
}
/** Newton steps from a seed (a, b) to the surface point nearest (px, py, pz), using zero-alloc inward finite differences. */
function newtonUV(x: Inversion, startA: number, startB: number, px: number, py: number, pz: number, outUV: Float64Array): void {
  const { atInto, U, V } = x;
  const u0 = U[0], u1 = U[1], v0 = V[0], v1 = V[1];
  const tolU = 1e-14 * (u1 - u0), tolV = 1e-14 * (v1 - v0);
  let a = startA, b = startB;
  for (let it = 0; it < 40; it++) {
    const h = 1e-7, ia = inward(a, U, h), ib = inward(b, V, h);
    const da = ia - a, db = ib - b;
    atInto(ia, b, _pa);
    atInto(a, b, _p0);
    atInto(a, ib, _pb);
    const qx = _p0[0], qy = _p0[1], qz = _p0[2];
    const invDa = 1 / da, invDb = 1 / db;
    const sux = (_pa[0] - qx) * invDa, suy = (_pa[1] - qy) * invDa, suz = (_pa[2] - qz) * invDa;
    const svx = (_pb[0] - qx) * invDb, svy = (_pb[1] - qy) * invDb, svz = (_pb[2] - qz) * invDb;
    const g11 = sux * sux + suy * suy + suz * suz;
    const g12 = sux * svx + suy * svy + suz * svz;
    const g22 = svx * svx + svy * svy + svz * svz;
    const det = g11 * g22 - g12 * g12;
    if (Math.abs(det) < 1e-300) break;
    const rx = px - qx, ry = py - qy, rz = pz - qz;
    const curD2 = rx * rx + ry * ry + rz * rz;
    const r1 = rx * sux + ry * suy + rz * suz;
    const r2 = rx * svx + ry * svy + rz * svz;
    const stepA = (r1 * g22 - r2 * g12) / det, stepB = (g11 * r2 - g12 * r1) / det;
    let na = Math.min(u1, Math.max(u0, a + stepA)), nb = Math.min(v1, Math.max(v0, b + stepB));
    atInto(na, nb, _p0);
    let nD2 = (px - _p0[0]) ** 2 + (py - _p0[1]) ** 2 + (pz - _p0[2]) ** 2;
    if (nD2 > curD2) {
      let lam = 0.5;
      for (let ls = 0; ls < 12 && nD2 > curD2; ls++, lam *= 0.5) {
        na = Math.min(u1, Math.max(u0, a + lam * stepA));
        nb = Math.min(v1, Math.max(v0, b + lam * stepB));
        atInto(na, nb, _p0);
        nD2 = (px - _p0[0]) ** 2 + (py - _p0[1]) ** 2 + (pz - _p0[2]) ** 2;
      }
      if (nD2 > curD2) break;
    }
    const daStep = na - a, dbStep = nb - b;
    a = na; b = nb;
    if (Math.abs(daStep) < tolU && Math.abs(dbStep) < tolV) break;
  }
  outUV[0] = a; outUV[1] = b;
}
/** A boundary point's (u, v): Newton from the four nearest seeds (nearest first, ties in grid order). */
function invert(x: Inversion, px: number, py: number, pz: number, hint?: XY): XY {
  const { seedCount, seedU, seedV, seedP, atInto, done } = x;
  let bestU = 0, bestV = 0, bd = Infinity;
  if (hint) {
    newtonUV(x, hint[0], hint[1], px, py, pz, _uvTmp);
    const qu = _uvTmp[0], qv = _uvTmp[1];
    atInto(qu, qv, _p0);
    const d = Math.hypot(_p0[0] - px, _p0[1] - py, _p0[2] - pz);
    if (d < bd) { bd = d; bestU = qu; bestV = qv; }
    if (d <= done) return [bestU, bestV];
  }
  let i0 = -1, i1 = -1, i2 = -1, i3 = -1;
  let d0 = Infinity, d1 = Infinity, d2 = Infinity, d3 = Infinity;
  for (let i = 0, o = 0; i < seedCount; i++, o += 3) {
    const dx = seedP[o] - px, dy = seedP[o + 1] - py, dz = seedP[o + 2] - pz;
    const d = dx * dx + dy * dy + dz * dz;
    if (d >= d3) continue;
    if (d < d0) { d3 = d2; i3 = i2; d2 = d1; i2 = i1; d1 = d0; i1 = i0; d0 = d; i0 = i; }
    else if (d < d1) { d3 = d2; i3 = i2; d2 = d1; i2 = i1; d1 = d; i1 = i; }
    else if (d < d2) { d3 = d2; i3 = i2; d2 = d; i2 = i; }
    else { d3 = d; i3 = i; }
  }
  if (bd === Infinity && i0 >= 0) { bestU = seedU[i0]; bestV = seedV[i0]; }
  for (let k = 0; k < 4; k++) {
    const idx = k === 0 ? i0 : k === 1 ? i1 : k === 2 ? i2 : i3;
    if (idx < 0) break;
    newtonUV(x, seedU[idx], seedV[idx], px, py, pz, _uvTmp);
    const qu = _uvTmp[0], qv = _uvTmp[1];
    atInto(qu, qv, _p0);
    const d = Math.hypot(_p0[0] - px, _p0[1] - py, _p0[2] - pz);
    if (d < bd) { bd = d; bestU = qu; bestV = qv; }
    if (d <= done) break;
  }
  return [bestU, bestV];
}
/**
 * A boundary ring's (u, v) with each run of three or more consecutive points along one parameter line (the coordinate
 * the same to 1e-7 of its span — a trim along an iso-line: a revolved face cut at a circle) set to one value. Inverted
 * one by one they wobble about the line (by rounding, and by a Boolean's fitted pieces of the trim, 1e-8 off it), and
 * the ear-clipping then stacks zero-area triangles on both sides of it, which in space are chords across the face's
 * opening (D91). (For the triangulation only: the points stay where they are, and their (u, v) are put back after.)
 */
function unwrapPeriodicSeamRuns(ring: XY[], U: readonly number[], V: readonly number[], closedU: boolean, closedV: boolean): XY[] {
  if (!closedU && !closedV) return ring;
  const out = ring.map(q => [q[0], q[1]] as [number, number]);
  const n = out.length;
  for (const k of [0, 1] as const) {
    if (k === 0 ? !closedU : !closedV) continue;
    const D = k === 0 ? U : V;
    const span = D[1] - D[0];
    const mid = 0.5 * (D[0] + D[1]);
    const eps = 1e-4 * span;
    const onSeam = new Uint8Array(n);
    let anyInterior = false;
    for (let i = 0; i < n; i++) {
      const v = out[i][k];
      if (Math.abs(v - D[0]) <= eps || Math.abs(v - D[1]) <= eps) onSeam[i] = 1;
      else anyInterior = true;
    }
    if (!anyInterior) continue;
    // Start scanning from a non-seam vertex so every contiguous seam run wraps cleanly.
    let start = 0;
    while (start < n && onSeam[start]) start++;
    let i = 0;
    while (i < n) {
      const idx = (start + i) % n;
      if (!onSeam[idx]) { i++; continue; }
      let j = i;
      while (j < n && onSeam[(start + j) % n]) j++;
      const prevCoord = out[(start + i - 1 + n) % n][k];
      const nextCoord = out[(start + j) % n][k];
      const prevHigh = prevCoord > mid;
      const nextHigh = nextCoord > mid;
      if (prevHigh === nextHigh) {
        const target = prevHigh ? D[1] : D[0];
        for (let q = i; q < j; q++) out[(start + q) % n][k] = target;
      } else {
        // Rare single-point seam crossing: align with whichever neighbor is closer to a seam end.
        const distPrev = Math.min(Math.abs(prevCoord - D[0]), Math.abs(prevCoord - D[1]));
        const distNext = Math.min(Math.abs(nextCoord - D[0]), Math.abs(nextCoord - D[1]));
        const target = (distPrev <= distNext ? prevHigh : nextHigh) ? D[1] : D[0];
        for (let q = i; q < j; q++) out[(start + q) % n][k] = target;
      }
      i = j;
    }
  }
  return out;
}
function snapIsoRuns(ring: XY[], U: readonly number[], V: readonly number[]): XY[] {
  const out = ring.map(q => [q[0], q[1]] as [number, number]), n = out.length;
  for (const k of [0, 1] as const) {
    const eps = 1e-7 * Math.abs(k === 0 ? U[1] - U[0] : V[1] - V[0]);
    // (Runs start where the previous point is off the line: a ring that is one run is left as it is.)
    let start = 0; while (start < n && Math.abs(out[start][k] - out[(start + n - 1) % n][k]) <= eps) start++;
    if (start === n) continue;
    for (let i = 0; i < n;) {
      const a = (start + i) % n; let j = i + 1;
      while (j < n && Math.abs(out[(start + j) % n][k] - out[a][k]) <= eps) j++;
      // (The mean kept within the run's own values: (x + x + x) / 3 can round past x, at the domain's end outside it.)
      if (j - i >= 3) { let m = 0, lo = Infinity, hi = -Infinity; for (let q = i; q < j; q++) { const x = out[(start + q) % n][k]; m += x; lo = Math.min(lo, x); hi = Math.max(hi, x); } m = Math.min(hi, Math.max(lo, m / (j - i))); for (let q = i; q < j; q++) out[(start + q) % n][k] = m; }
      i = j;
    }
  }
  return out;
}
/** The i-th of n steps across [D0, D1], the last D1 itself (D0 + (D1 − D0)·n/n can round past it, out of the domain). */
const spaced = (D: readonly number[], i: number, n: number): number => i >= n ? D[1] : D[0] + (D[1] - D[0]) * i / n;
/** A normal-only local net; every shifted subtraction is exact, and native coordinate limits stay valid. */
function localNormalSurface(S: Surface): Surface | null {
  const lo: Point = [Infinity, Infinity, Infinity], hi: Point = [-Infinity, -Infinity, -Infinity], origin: Point = [0, 0, 0];
  for (const row of S.controlPoints) for (const p of row) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); }
  for (let k = 0; k < 3; k++) {
    // Same-sign values and midpoint are within a factor two: Sterbenz subtraction is exact.
    // Wide/cross-zero axes stay untouched, avoiding a new rounding loss or a doubled native range.
    if (lo[k] > 0 && hi[k] <= 2 * lo[k] || hi[k] < 0 && -lo[k] <= -2 * hi[k]) origin[k] = (lo[k] + hi[k]) / 2;
  }
  if (origin[0] === 0 && origin[1] === 0 && origin[2] === 0) return null;
  const controlPoints: Point[][] = [];
  for (const row of S.controlPoints) {
    const local: Point[] = [];
    for (const p of row) local.push(sub(p, origin));
    controlPoints.push(local);
  }
  return { ...S, controlPoints };
}
export function surfaceTriangles(face: Brep['faces'][number], rings: Point[][], step: number, near = 0, capacity?: NativeMeshPreparationGuard, shallowSagittaTol = 0): { pts: Point[]; tris: [number, number, number][]; uv: XY[]; domain: [number, number, number][]; normals: (Point | null)[]; boundaryCount: number } | { crossingRings: XY[][] } {
  if (capacity) { let count = 0; for (const r of rings) count += r.length; capacity.check('boundary', face.id, count); capacity.check('face-points', face.id, count); }
  const S = face.surface as Surface, { u: U, v: V } = surfaceDomain(S), atInto = surfaceEvaluatorInto(S);
  let worldD1Into: ReturnType<typeof surfaceD1Into> | null = null;
  const getWorldD1Into = () => (worldD1Into ??= surfaceD1Into(S));
  // Arc-length scale of each direction (preserve exact 1-chord scale for open faces; use 4-segment polyline only when closed/periodic).
  let Lu = 0, Lv = 0;
  for (let i = 0; i < 8; i++) {
    const a = U[0] + (U[1] - U[0]) * (i + 0.5) / 8, b = V[0] + (V[1] - V[0]) * (i + 0.5) / 8;
    atInto(U[1], b, _pa); atInto(U[0], b, _p0);
    Lu += dist(_pa, _p0) / 8;
    atInto(a, V[1], _pa); atInto(a, V[0], _p0);
    Lv += dist(_pa, _p0) / 8;
  }
  const faceScale = Lu + Lv > 0 ? Lu + Lv : 1;
  const seamCloseTol = Math.max(1e-6 * faceScale, Math.min(near, 1e-3 * faceScale));
  let closedU = true;
  for (let i = 0; i <= 4; i++) {
    const b = V[0] + (V[1] - V[0]) * i / 4;
    atInto(U[0], b, _p0); atInto(U[1], b, _pa);
    if (dist(_pa, _p0) > seamCloseTol) { closedU = false; break; }
  }
  let closedV = true;
  for (let i = 0; i <= 4; i++) {
    const a = U[0] + (U[1] - U[0]) * i / 4;
    atInto(a, V[0], _p0); atInto(a, V[1], _pa);
    if (dist(_pa, _p0) > seamCloseTol) { closedV = false; break; }
  }
  if (closedU) {
    Lu = 0;
    for (let i = 0; i < 8; i++) {
      const b = V[0] + (V[1] - V[0]) * (i + 0.5) / 8;
      let segU = 0;
      atInto(U[0], b, _p0);
      for (let s = 1; s <= 4; s++) {
        atInto(U[0] + (U[1] - U[0]) * s / 4, b, _pa);
        segU += dist(_pa, _p0);
        _p0[0] = _pa[0]; _p0[1] = _pa[1]; _p0[2] = _pa[2];
      }
      Lu += segU / 8;
    }
  }
  if (closedV) {
    Lv = 0;
    for (let i = 0; i < 8; i++) {
      const a = U[0] + (U[1] - U[0]) * (i + 0.5) / 8;
      let segV = 0;
      atInto(a, V[0], _p0);
      for (let s = 1; s <= 4; s++) {
        atInto(a, V[0] + (V[1] - V[0]) * s / 4, _pa);
        segV += dist(_pa, _p0);
        _p0[0] = _pa[0]; _p0[1] = _pa[1]; _p0[2] = _pa[2];
      }
      Lv += segV / 8;
    }
  }
  // Analytical Su × Sv via zero-alloc surfaceD1Into, with inward finite-difference fallback on C0 interior knots
  // or degenerate derivatives, and inward pole limit matching the established scale threshold.
  const normalSurface = localNormalSurface(S);
  const normalAtInto = normalSurface ? surfaceEvaluatorInto(normalSurface) : atInto;
  const scaleSq = faceScale * faceScale;
  const minFdNormal = 1e-20 * scaleSq;
  const normalAtFd = (u: number, v: number, out: Float64Array): number => {
    const h = 1e-6, a = inward(u, U, h), b = inward(v, V, h);
    normalAtInto(a, v, _pa);
    normalAtInto(u, v, _p0);
    normalAtInto(u, b, _pb);
    const ux = _pa[0] - _p0[0], uy = _pa[1] - _p0[1], uz = _pa[2] - _p0[2];
    const vx = _pb[0] - _p0[0], vy = _pb[1] - _p0[1], vz = _pb[2] - _p0[2];
    const s = Math.sign(a - u) * Math.sign(b - v);
    const nx = (uy * vz - uz * vy) * s, ny = (uz * vx - ux * vz) * s, nz = (ux * vy - uy * vx) * s;
    out[0] = nx; out[1] = ny; out[2] = nz;
    return Math.hypot(nx, ny, nz);
  };
  const normalUnitAt = (u: number, v: number, out: Float64Array): boolean => {
    const l = normalAtFd(u, v, out);
    if (l > minFdNormal) {
      out[0] /= l; out[1] /= l; out[2] /= l;
      return true;
    }
    return false;
  };
  // At a pole the normal is the limit from inside the domain.
  const normalInto = (u: number, v: number, out: Float64Array): void => {
    if (normalUnitAt(u, v, out)) return;
    const u2 = inward(u, U, 1e-5), v2 = inward(v, V, 1e-5);
    if (normalUnitAt(u2, v2, out)) return;
    const l = normalAtFd(u2, v2, out);
    if (l > 0) { out[0] /= l; out[1] /= l; out[2] /= l; } else { out[0] = 0; out[1] = 0; out[2] = 0; }
  };
  const turning = (along: 0 | 1) => {
    let worst = 0;
    for (let j = 0; j <= 8; j++) {
      let acc = 0;
      const fixed = along === 0 ? spaced(V, j, 8) : spaced(U, j, 8);
      if (along === 0) normalInto(spaced(U, 0, 8), fixed, _n0);
      else normalInto(fixed, spaced(V, 0, 8), _n0);
      let px = _n0[0], py = _n0[1], pz = _n0[2];
      for (let i = 1; i <= 8; i++) {
        if (along === 0) normalInto(spaced(U, i, 8), fixed, _n1);
        else normalInto(fixed, spaced(V, i, 8), _n1);
        const cx = _n1[0], cy = _n1[1], cz = _n1[2];
        acc += Math.acos(clamp(px * cx + py * cy + pz * cz, -1, 1));
        px = cx; py = cy; pz = cz;
      }
      if (acc > worst) worst = acc;
    }
    return worst;
  };
  const turnU = turning(0), turnV = turning(1);
  const maxTurnAxis = clamp(Math.round(Math.PI / 2 / step) * 8, 64, 256);
  let nu = Math.min(maxTurnAxis, Math.ceil(turnU / step)), nv = Math.min(maxTurnAxis, Math.ceil(turnV / step));
  // Adapt UV seed density per direction: exact linear directions (degree 1, 2 poles) converge from 4 intervals,
  // while curved/multi-span directions retain full 24-interval seed density for twisted/helical faces.
  const dirSeeds = (degree: number, poleCount: number): number => (degree <= 1 && poleCount <= 2 ? 4 : 24);
  const Nu = dirSeeds(S.degreeU, S.controlPoints.length);
  const Nv = dirSeeds(S.degreeV, S.controlPoints[0].length);
  const maxSeeds = (Nu + 1) * (Nv + 1), poles = polesOf(S);
  // Shallow curved dome/arc interior ring subdivision (#6052): when a face has a pole (revolved dome/lens)
  // or a boundary circular arc that needed sagitta refinement, ensure interior UV rings along shallow curved
  // directions (< 90° turning) also meet the geometric perpendicular chord sagitta tolerance.
  const effShallowSagTol = shallowSagittaTol > 0
    ? shallowSagittaTol
    : (poles.length > 0 ? shallowArcSagittaTol(faceScale, Math.PI / (2 * step)) : 0);
  if (effShallowSagTol > 0) {
    const isoPerpSagitta = (along: 0 | 1): number => {
      let worst = 0;
      for (let j = 1; j <= 3; j++) {
        const fixed = along === 0 ? spaced(V, j, 4) : spaced(U, j, 4);
        if (along === 0) {
          atInto(U[0], fixed, _pa);
          atInto(U[1], fixed, _pb);
          atInto(0.5 * (U[0] + U[1]), fixed, _p0);
        } else {
          atInto(fixed, V[0], _pa);
          atInto(fixed, V[1], _pb);
          atInto(fixed, 0.5 * (V[0] + V[1]), _p0);
        }
        const cx = _pb[0] - _pa[0], cy = _pb[1] - _pa[1], cz = _pb[2] - _pa[2];
        const c2 = cx * cx + cy * cy + cz * cz;
        if (!(c2 > 1e-24)) continue;
        const rx = _p0[0] - _pa[0], ry = _p0[1] - _pa[1], rz = _p0[2] - _pa[2];
        const f = clamp((rx * cx + ry * cy + rz * cz) / c2, 0, 1);
        const s = Math.hypot(rx - f * cx, ry - f * cy, rz - f * cz);
        if (s > worst) worst = s;
      }
      return worst;
    };
    const sagCap = Math.min(maxTurnAxis, Math.max(16, Math.round(Math.PI / 2 / step) * 4));
    if (S.degreeU >= 2 && turnU < Math.PI / 2 - 1e-6) {
      const sagU = isoPerpSagitta(0);
      if (sagU > effShallowSagTol * Math.max(1, nu) * Math.max(1, nu)) {
        nu = Math.min(sagCap, Math.max(nu, Math.ceil(Math.sqrt(sagU / effShallowSagTol))));
      }
    }
    if (S.degreeV >= 2 && turnV < Math.PI / 2 - 1e-6) {
      const sagV = isoPerpSagitta(1);
      if (sagV > effShallowSagTol * Math.max(1, nv) * Math.max(1, nv)) {
        nv = Math.min(sagCap, Math.max(nv, Math.ceil(Math.sqrt(sagV / effShallowSagTol))));
      }
    }
  }
  // Induced surface + Gauss-map metric (#4208): balance physical arc length with normal-turning scale
  // R_ref * d(theta) so high-aspect narrow blends/fillets (R >> r) maintain ~1:1 angular step cells
  // during Delaunay flips and longest-edge bisection instead of subdividing the long rail O(R/r) times.
  const arcAspect = (Lu > 0 && Lv > 0) ? Math.max(Lu / Lv, Lv / Lu) : 1;
  const rCurvRef = (arcAspect >= 4 && turnU > 0.2 && turnV > 0.2) ? Math.max(Lu / turnU, Lv / turnV) : 0;
  const effLu = rCurvRef > 0 ? Math.hypot(Lu || 1, rCurvRef * turnU) : (Lu || 1);
  const effLv = rCurvRef > 0 ? Math.hypot(Lv || 1, rCurvRef * turnV) : (Lv || 1);
  const ku = effLu / (U[1] - U[0]), kv = effLv / (V[1] - V[0]);
  capacity?.check('seed-records', face.id, maxSeeds);
  // Compute exact Sterbenz-safe local frame before building the seed grid so off-origin faces evaluate seeds once.
  const localOrigin = localOriginOf(S, rings);
  let invAtInto = atInto;
  let invD1Into: ReturnType<typeof surfaceD1Into>;
  if (localOrigin) {
    const controlPoints: Point[][] = [];
    for (const row of S.controlPoints) {
      const localRow: Point[] = [];
      for (const p of row) localRow.push(sub(p, localOrigin));
      controlPoints.push(localRow);
    }
    const localSurface = { ...S, controlPoints };
    invAtInto = surfaceEvaluatorInto(localSurface);
    invD1Into = surfaceD1Into(localSurface);
  } else {
    invD1Into = getWorldD1Into();
  }
  const seedU = new Float64Array(maxSeeds), seedV = new Float64Array(maxSeeds), seedP = new Float64Array(maxSeeds * 3);
  let seedCount = 0;
  for (let i = 0; i <= Nu; i++) {
    const a = spaced(U, i, Nu);
    if (poles.length && poles.some(q => q.along === 1 && a === q.at)) continue;
    for (let j = 0; j <= Nv; j++) {
      const b = spaced(V, j, Nv);
      if (poles.length && poles.some(q => q.along === 0 && b === q.at)) continue;
      invAtInto(a, b, _p0);
      const o = seedCount * 3;
      seedU[seedCount] = a; seedV[seedCount] = b;
      seedP[o] = _p0[0]; seedP[o + 1] = _p0[1]; seedP[o + 2] = _p0[2];
      seedCount++;
    }
  }
  if (localOrigin) capacity?.check('local-seeds', face.id, seedCount);
  const inv: Inversion = {
    atInto: invAtInto,
    d1Into: invD1Into,
    U, V, seedCount, seedU, seedV, seedP, done: 1e-12 * faceScale,
  };
  // A boundary point at a pole stands for a whole side of the domain: it becomes that side's two ends
  // (at its neighbours' free coordinate), so the domain polygon stays a polygon; the triangles on that
  // side collapse in space and are dropped at the end.
  const atPole = (p: Point) => poles.find(q => dist(p, q.point) <= 1e-9 * faceScale);
  const pts: Point[] = [], uv: XY[] = [], ringSizes: number[] = [], inverted: (XY | null)[] = [], polar3 = new Set<Point>();
  const ox = localOrigin ? localOrigin[0] : 0, oy = localOrigin ? localOrigin[1] : 0, oz = localOrigin ? localOrigin[2] : 0;
  for (const r of rings) {
    let prevUv: XY | undefined;
    const rawExact = r.map(p => {
      prevUv = invert(inv, p[0] - ox, p[1] - oy, p[2] - oz, prevUv);
      return prevUv;
    });
    const exact = closedU || closedV ? unwrapPeriodicSeamRuns(rawExact, U, V, closedU, closedV) : rawExact;
    const base = snapIsoRuns(exact, U, V), before = pts.length;
    r.forEach((p, i) => {
      const q = atPole(p);
      if (!q) { capacity?.check('face-points', face.id, pts.length + 1); pts.push(p); uv.push(base[i]); inverted.push(exact[i]); return; }
      capacity?.check('face-points', face.id, pts.length + 2); inverted.push(null, null);
      const free = (k: number) => base[(k + r.length) % r.length][q.along];
      const end = (f: number): XY => q.along === 0 ? [f, q.at] : [q.at, f];
      // (The boundary's own point — the vertex's, which every face meeting there shares — not the surface's evaluation of
      // its pole, a rounding apart: the faces round a horn torus's apex would crack there, D92.)
      pts.push(p, p); uv.push(end(free(i - 1)), end(free(i + 1))); polar3.add(p);
    });
    ringSizes.push(pts.length - before);
  }
  rings = []; { let o = 0; for (const n of ringSizes) { rings.push(pts.slice(o, o + n)); o += n; } }
  // (One boundary point met twice — a cut's loop touching the domain's side there, each run snapped to its iso line on its
  // own — takes one parameter pair: a few ulps apart, ear clipping found no ear at the near-pinch, where an exact one
  // passes. A seam's two sides lie a period apart and stay as they are. L4 fuzz 20261023 #110, D270.)
  { const first = new Map<string, number>(), close = 1e-9 * (U[1] - U[0] + V[1] - V[0]);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]; if (polar3.has(p)) continue;
      const k = `${p[0]},${p[1]},${p[2]}`, j = first.get(k);
      if (j === undefined) first.set(k, i); else if (Math.abs(uv[i][0] - uv[j][0]) <= close && Math.abs(uv[i][1] - uv[j][1]) <= close) uv[i] = uv[j];
    } }
  const flat = (q: XY): XY => [q[0] * ku, q[1] * kv];
  // The boundary must lie on the surface (a curve off it would be projected, not tessellated): within 1e-5 of the face's
  // size, or its edges' own tolerance where that is more.
  const off3 = Math.max(1e-5 * (Lu + Lv) + 1e-6, near);
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    atInto(uv[i][0], uv[i][1], _p0);
    if (dist(_p0, p) > off3) brepGeometry(`tessellation: an edge of face ${face.id} does not lie on its surface`);
  }
  let area = 0; const outerN = rings[0].length;
  for (let i = 0; i < outerN; i++) { const a = flat(uv[i]), b = flat(uv[(i + 1) % outerN]); area += a[0] * b[1] - b[0] * a[1]; }
  const flip = area < 0, mirror = (q: XY): XY => flip ? [-q[0], q[1]] : q;
  let off = 0; const ringsUV = rings.map(r => { const out = uv.slice(off, off + r.length).map(q => mirror(flat(q))); off += r.length; return out; });
  const size = (a: XY, b: XY, c: XY) => Math.max(dist2(a, b), dist2(b, c), dist2(c, a));
  const outer = ringsUV[0], holes = ringsUV.slice(1);
  const tryTriangulate = (
    o: readonly XY[],
    hs: readonly (readonly XY[])[],
    cost: ((a: XY, b: XY, c: XY) => number) | undefined,
    rightward: boolean,
  ): [number, number, number][] | null => {
    try {
      return triangulatePolygon(o, hs, cost, rightward, capacity, face.id);
    } catch (e) {
      if (e instanceof BrepError && e.code === 'GEOMETRY' && e.message.includes('hole is not inside')) return null;
      throw e;
    }
  };
  let tris = tryTriangulate(outer, holes, size, false);
  // A nearest bridge can turn back along a hole boundary (single or multi-hole) and leave no ear (#5265).
  // Retry with rightward bridge and/or default ear-cost ordering, verifying exact multi-ring boundary parity.
  if (!tris && holes.length >= 1) {
    const retry = tryTriangulate(outer, holes, size, true);
    if (retry && (holes.length === 1 && hasDisjointSimpleRings(outer, holes[0]) ? matchesPolygonBoundary(outer, holes[0], retry) : matchesMultiRingPolygonBoundary(outer, holes, retry))) {
      tris = retry;
    }
  }
  if (!tris) {
    for (const rightward of holes.length >= 1 ? [false, true] : [false]) {
      const retry = tryTriangulate(outer, holes, undefined, rightward);
      if (retry && matchesMultiRingPolygonBoundary(outer, holes, retry)) { tris = retry; break; }
    }
  }
  if (!tris) {
    // Compact sub-tolerance duplicate / zero-length hairpin UV spikes while preserving exact vertex index mapping (#5265).
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let r = 0; r < ringsUV.length; r++) for (let i = 0; i < ringsUV[r].length; i++) {
      const q = ringsUV[r][i];
      if (q[0] < minX) minX = q[0]; if (q[0] > maxX) maxX = q[0];
      if (q[1] < minY) minY = q[1]; if (q[1] > maxY) maxY = q[1];
    }
    const uvTol = 1e-12 * Math.max(1, Math.hypot(maxX - minX, maxY - minY));
    const compactRings: XY[][] = [];
    const indexMap: number[] = [];
    let baseOff = 0;
    let compacted = false;
    for (let r = 0; r < ringsUV.length; r++) {
      const src = ringsUV[r];
      const keepIdx: number[] = [];
      for (let i = 0; i < src.length; i++) {
        const cur = src[i];
        if (keepIdx.length > 0) {
          const prev = src[keepIdx[keepIdx.length - 1]];
          if (dist2(cur, prev) <= uvTol) { compacted = true; continue; }
        }
        keepIdx.push(i);
      }
      while (keepIdx.length > 2) {
        const first = src[keepIdx[0]], last = src[keepIdx[keepIdx.length - 1]];
        if (dist2(first, last) <= uvTol) { keepIdx.pop(); compacted = true; } else break;
      }
      // Remove back-and-forth hairpin spikes (prev == next within uvTol).
      let trimmed = true;
      while (trimmed && keepIdx.length > 3) {
        trimmed = false;
        for (let i = 0; i < keepIdx.length && keepIdx.length > 3; i++) {
          const prev = src[keepIdx[(i - 1 + keepIdx.length) % keepIdx.length]];
          const next = src[keepIdx[(i + 1) % keepIdx.length]];
          if (dist2(next, prev) <= uvTol) {
            keepIdx.splice(i, 1);
            compacted = true;
            trimmed = true;
            break;
          }
        }
      }
      compactRings.push(keepIdx.map(i => src[i]));
      for (let i = 0; i < keepIdx.length; i++) indexMap.push(baseOff + keepIdx[i]);
      baseOff += src.length;
    }
    if (compacted && compactRings[0].length >= 3 && compactRings.slice(1).every(h => h.length >= 3)) {
      const cOuter = compactRings[0], cHoles = compactRings.slice(1);
      for (const [cost, rightward] of [[size, false], [size, true], [undefined, false], [undefined, true]] as const) {
        if (rightward && cHoles.length === 0) continue;
        const retry = tryTriangulate(cOuter, cHoles, cost, rightward);
        if (retry && matchesMultiRingPolygonBoundary(cOuter, cHoles, retry)) {
          tris = retry.map(([a, b, c]) => [indexMap[a], indexMap[b], indexMap[c]] as [number, number, number]);
          break;
        }
      }
    }
  }
  if (!tris) return { crossingRings: ringsUV };
  const cosStep = Math.cos(1.5 * step);
  let nTris = tris.length;
  let triCap = Math.max(64, nTris * 2);
  let triV = new Int32Array(triCap * 3);
  for (let t = 0; t < nTris; t++) {
    const tri = tris[t], o = t * 3;
    triV[o] = tri[0]; triV[o + 1] = tri[1]; triV[o + 2] = tri[2];
  }
  const pushTri = (a: number, b: number, c: number): number => {
    if (nTris >= triCap) {
      triCap <<= 1;
      const next = new Int32Array(triCap * 3);
      next.set(triV);
      triV = next;
    }
    const t = nTris++, o = t * 3;
    triV[o] = a; triV[o + 1] = b; triV[o + 2] = c;
    return t;
  };
  const adj = createEdgeAdjacency(nTris * 3, face.id, capacity);
  const link = (t: number) => { const o = t * 3; adj.link(triV[o], triV[o + 1], triV[o + 2], t); };
  const unlink = (t: number) => { const o = t * 3; adj.unlink(triV[o], triV[o + 1], triV[o + 2], t); };
  for (let t = 0; t < nTris; t++) link(t);
  // Flat growable vertex arrays (domain uv, scaled domain sx/sy, 3D positions, surface unit normals).
  let sCap = Math.max(64, uv.length * 2);
  let uu = new Float64Array(sCap);
  let vv = new Float64Array(sCap);
  let sx = new Float64Array(sCap);
  let sy = new Float64Array(sCap);
  let posX = new Float64Array(sCap);
  let posY = new Float64Array(sCap);
  let posZ = new Float64Array(sCap);
  let nrmX = new Float64Array(sCap);
  let nrmY = new Float64Array(sCap);
  let nrmZ = new Float64Array(sCap);
  for (let i = 0; i < uv.length; i++) {
    const u0 = uv[i][0], v0 = uv[i][1], p = pts[i];
    uu[i] = u0; vv[i] = v0;
    sx[i] = flip ? -(u0 * ku) : u0 * ku;
    sy[i] = v0 * kv;
    posX[i] = p[0]; posY[i] = p[1]; posZ[i] = p[2];
    normalInto(u0, v0, _n0);
    nrmX[i] = _n0[0]; nrmY[i] = _n0[1]; nrmZ[i] = _n0[2];
  }
  const pushVert = (idx: number, px: number, py: number, pz: number, u: number, v: number) => {
    if (idx >= sCap) {
      sCap <<= 1;
      const growF64 = (a: Float64Array) => { const n = new Float64Array(sCap); n.set(a); return n; };
      uu = growF64(uu); vv = growF64(vv); sx = growF64(sx); sy = growF64(sy);
      posX = growF64(posX); posY = growF64(posY); posZ = growF64(posZ);
      nrmX = growF64(nrmX); nrmY = growF64(nrmY); nrmZ = growF64(nrmZ);
    }
    uu[idx] = u; vv[idx] = v;
    sx[idx] = flip ? -(u * ku) : u * ku;
    sy[idx] = v * kv;
    posX[idx] = px; posY[idx] = py; posZ[idx] = pz;
    normalInto(u, v, _n0);
    nrmX[idx] = _n0[0]; nrmY[idx] = _n0[1]; nrmZ[idx] = _n0[2];
  };
  const len2 = (a: number, b: number) => {
    const du = (uu[a] - uu[b]) * ku, dv = (vv[a] - vv[b]) * kv;
    return Math.sqrt(du * du + dv * dv) + 1e-15 * (a + b) / (a * b + 1);
  };
  // (The first of the longest, a–b, b–c, c–a in turn, as the reduce had it.)
  let wX = 0, wY = 0;
  const setWidest = (t: number) => {
    const o = t * 3, a = triV[o], b = triV[o + 1], c = triV[o + 2];
    let x = a, y = b, best = len2(a, b);
    const lbc = len2(b, c);
    if (lbc > best) { x = b; y = c; best = lbc; }
    if (len2(c, a) > best) { x = c; y = a; }
    wX = x; wY = y;
  };
  // Bent: an interior edge across which the normal turns by more than 1.5 steps (boundary chords are
  // already one step long and cannot be split), bounded by a Float32-safe minimum spatial and parametric
  // step so inverted/folded or pinched surfaces never hang or emit sub-ULP Float32 sliver triangles.
  const interior = adj.isInterior;
  let coordScale = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], ax = Math.abs(p[0]), ay = Math.abs(p[1]), az = Math.abs(p[2]);
    if (ax > coordScale) coordScale = ax;
    if (ay > coordScale) coordScale = ay;
    if (az > coordScale) coordScale = az;
  }
  if (coordScale === 0) coordScale = 1;
  const unitCap = Math.min(1, faceScale);
  const minUv = Math.max(1e-4 * faceScale, 1e-6 * unitCap);
  const min3d = Math.max(1e-4 * faceScale, 8e-6 * coordScale, 1e-5 * unitCap);
  const min3dSq = min3d * min3d;
  // Edges at a pole are left out: its normal depends on the direction it is approached from (a cone tip).
  const hasPoles = polar3.size > 0;
  const poleCount = hasPoles ? pts.length : 0;
  const poleMask = hasPoles ? new Uint8Array(poleCount) : null;
  if (poleMask) for (let i = 0; i < poleCount; i++) if (polar3.has(pts[i])) poleMask[i] = 1;
  const atPoleIdx = (i: number) => hasPoles && i < poleCount && poleMask![i] === 1;
  const canBisect = (x: number, y: number): boolean => {
    if (!interior(x, y) || atPoleIdx(x) || atPoleIdx(y)) return false;
    if (len2(x, y) <= minUv) return false;
    // Prevent ping-pong bisection from collapsing interior vertices onto a domain boundary iso-line (#5689).
    const nearSide = (a: number, b: number, lo: number, hi: number): boolean => {
      const m = 0.5 * (a + b), e = 1e-5 * (hi - lo);
      return ((Math.abs(a - lo) <= e || Math.abs(b - lo) <= e) && m - lo <= e)
        || ((Math.abs(a - hi) <= e || Math.abs(b - hi) <= e) && hi - m <= e);
    };
    if (nearSide(uu[x], uu[y], U[0], U[1]) || nearSide(vv[x], vv[y], V[0], V[1])) return false;
    const dx = posX[x] - posX[y], dy = posY[x] - posY[y], dz = posZ[x] - posZ[y];
    if (dx * dx + dy * dy + dz * dz <= min3dSq) return false;
    const nx = nrmX[x], ny = nrmY[x], nz = nrmZ[x];
    const mx = nrmX[y], my = nrmY[y], mz = nrmZ[y];
    if (!(nx * nx + ny * ny + nz * nz > 0.5 && mx * mx + my * my + mz * mz > 0.5)) return false;
    // Prevent sub-tolerance sliver cascades that push bisected midpoints within tJuncTol (1e-5 mm) of an adjacent edge (#4470).
    const minSliverAlt = Math.max(2e-5 * unitCap, 1e-6 * coordScale);
    let safeAltitude = true;
    adj.forEachIncident(x, y, t => {
      if (!safeAltitude) return;
      const o = t * 3, v0 = triV[o], v1 = triV[o + 1], v2 = triV[o + 2];
      const c = v0 !== x && v0 !== y ? v0 : v1 !== x && v1 !== y ? v1 : v2;
      const vx = posX[c] - posX[x], vy = posY[c] - posY[x], vz = posZ[c] - posZ[x];
      const wx = posX[c] - posX[y], wy = posY[c] - posY[y], wz = posZ[c] - posZ[y];
      const cx = -dy * vz + dz * vy, cy = -dz * vx + dx * vz, cz = -dx * vy + dy * vx;
      const area2 = Math.hypot(cx, cy, cz);
      const maxOppLen = Math.max(Math.hypot(vx, vy, vz), Math.hypot(wx, wy, wz));
      if (area2 <= 2 * minSliverAlt * maxOppLen) safeAltitude = false;
    });
    return safeAltitude;
  };
  // (A flat triangle is left too: bisecting it only makes flat triangles.)
  const bentEdge = (x: number, y: number) =>
    canBisect(x, y) && (nrmX[x] * nrmX[y] + nrmY[x] * nrmY[y] + nrmZ[x] * nrmZ[y]) < cosStep;
  const bent = (t: number) => { const o = t * 3, a = triV[o], b = triV[o + 1], c = triV[o + 2]; return !flatOf(a, b, c) && (bentEdge(a, b) || bentEdge(b, c) || bentEdge(c, a)); };
  const across = adj.across;
  const bisect = (a: number, b: number) => {
    const m = pts.length, mu = (uu[a] + uu[b]) / 2, mv = (vv[a] + vv[b]) / 2, mid: XY = [mu, mv];
    capacity?.check('face-points', face.id, pts.length + 1);
    atInto(mu, mv, _p0);
    pts.push(clone3(_p0)); uv.push(mid); pushVert(m, _p0[0], _p0[1], _p0[2], mu, mv);
    adj.forEachIncident(a, b, t => {
      const o = t * 3, v0 = triV[o], v1 = triV[o + 1], v2 = triV[o + 2];
      const i = v0 === a ? 0 : v1 === a ? 1 : 2;
      const j = v0 === b ? 0 : v1 === b ? 1 : 2;
      const c = i + j === 1 ? v2 : i + j === 2 ? v1 : v0;
      const abFwd = j === (i === 2 ? 0 : i + 1);
      const x = abFwd ? a : b;
      const y = abFwd ? b : a;
      capacity?.check('face-triangles', face.id, nTris + 1);
      triV[o] = x; triV[o + 1] = m; triV[o + 2] = c;
      const nt = pushTri(m, y, c);
      adj.splitTri(t, nt, x, y, c, m);
    });
  };
  // Lawson flips to the Delaunay triangulation (in the arc-length scaled domain) of the ear-clipped
  // polygon: ears along a nearly straight boundary are slivers spanning long chords, which no
  // bisection of interior edges would otherwise remove.
  const orient = (a: number, b: number, c: number) => { const ax = sx[a], ay = sy[a]; return (sx[b] - ax) * (sy[c] - ay) - (sy[b] - ay) * (sx[c] - ax); };
  const incircle = (a: number, b: number, c: number, d: number) => {
    const dx = sx[d], dy = sy[d], r0x = sx[a] - dx, r0y = sy[a] - dy, r1x = sx[b] - dx, r1y = sy[b] - dy, r2x = sx[c] - dx, r2y = sy[c] - dy;
    return (0 + (r0x * r0x + r0y * r0y) * (r1x * r2y - r1y * r2x) + (r1x * r1x + r1y * r1y) * (r2x * r0y - r2y * r0x) + (r2x * r2x + r2y * r2y) * (r0x * r1y - r0y * r1x)) / 3;
  };
  const flatOf = (a: number, b: number, c: number) => { const l = Math.max(len2(a, b), len2(b, c), len2(c, a)); return Math.abs(orient(a, b, c)) <= 1e-9 * l * l; };
  const flipAll = () => {
    const count = nTris;
    if (count <= 1) return;
    let dirtyCur = new Uint8Array(count);
    let dirtyNext = new Uint8Array(count);
    dirtyCur.fill(1);
    let curMin = 0, curMax = count - 1, nextMin = count, nextMax = -1;
    const mark = (u: number | undefined, afterT: number) => {
      if (u === undefined) return;
      dirtyNext[u] = 1;
      if (u < nextMin) nextMin = u;
      if (u > nextMax) nextMax = u;
      if (u > afterT) {
        dirtyCur[u] = 1;
        if (u > curMax) curMax = u;
      }
    };
    const maxPass = 50 + count;
    for (let pass = 0, changed = true; changed && pass < maxPass; pass++) {
      changed = false;
      nextMin = count; nextMax = -1;
      for (let t = curMin; t <= curMax; t++) {
        if (dirtyCur[t] === 0) continue;
        dirtyCur[t] = 0;
        // (t's flatness, worked out once for its three edges: it changes only when t flips, which ends them.)
        let isFlat: boolean | undefined;
        const ot = t * 3, t0 = triV[ot], t1 = triV[ot + 1], t2 = triV[ot + 2];
        for (let e = 0; e < 3; e++) {
          const x = e === 0 ? t0 : e === 1 ? t1 : t2;
          const y = e === 0 ? t1 : e === 1 ? t2 : t0;
          const c = e === 0 ? t2 : e === 1 ? t0 : t1;
          const o = across(t, x, y);
          if (o === undefined) continue;
          const oo = o * 3, o0 = triV[oo], o1 = triV[oo + 1], o2 = triV[oo + 2];
          const d = o0 !== x && o0 !== y ? o0 : o1 !== x && o1 !== y ? o1 : o2;
          const lxy = len2(x, y), lxy2 = lxy * lxy, scale2 = lxy2 * lxy2;
          // A flat triangle (three boundary points in a line) has no circumcircle: flip it whenever it can be.
          isFlat ??= flatOf(t0, t1, t2);
          if (!isFlat && incircle(x, y, c, d) <= 1e-9 * scale2) continue;
          const lcd = len2(c, d), lcd2 = lcd * lcd;
          if (orient(c, x, d) <= 1e-12 * lcd2 || orient(d, y, c) <= 1e-12 * lcd2) continue;
          // (A flat triangle is flipped only if that leaves fewer flat ones: among points on one line — a long straight
          // boundary sampled finely, a SubD face's — flat triangles flip into flat triangles for ever, and every pass
          // up to the cap went round that cycle: a ~2k-face cage's tessellation 1 → 7 s.)
          if (isFlat && (+flatOf(c, x, d) + +flatOf(d, y, c)) >= 1 + +flatOf(o0, o1, o2)) continue;
          triV[ot] = c; triV[ot + 1] = x; triV[ot + 2] = d;
          triV[oo] = d; triV[oo + 1] = y; triV[oo + 2] = c;
          adj.flipQuad(t, o, x, y, c, d);
          changed = true;
          mark(t, t);
          mark(o, t);
          mark(across(t, c, x), t);
          mark(across(t, x, d), t);
          mark(across(o, d, y), t);
          mark(across(o, y, c), t);
          break;
        }
      }
      if (!changed) break;
      const tmp = dirtyCur; dirtyCur = dirtyNext; dirtyNext = tmp;
      curMin = nextMin; curMax = nextMax;
    }
  };
  const refine = () => {
    const maxBisects = clamp(nTris * 64, 8192, 2e5);
    for (let t = 0, bisects = 0; t < nTris && bisects < maxBisects;) {
      if (!bent(t)) { t++; continue; }
      let cur = t;
      setWidest(t);
      let x = wX, y = wY;
      for (let depth = 0; depth < 128; depth++) {
        const next = across(cur, x, y);
        if (next === undefined) break;
        setWidest(next);
        if ((wX === x && wY === y) || (wX === y && wY === x)) break;
        cur = next; x = wX; y = wY;
      }
      if (across(cur, x, y) === undefined || !canBisect(x, y)) {
        // The longest-edge path ends on the boundary or a minimal edge: split the most bent bisect-able interior edge of t itself.
        const o = t * 3, a = triV[o], b = triV[o + 1], c = triV[o + 2];
        let bestDot = cosStep, bx = -1, by = -1;
        if (bentEdge(a, b)) { const d = nrmX[a] * nrmX[b] + nrmY[a] * nrmY[b] + nrmZ[a] * nrmZ[b]; if (d < bestDot) { bestDot = d; bx = a; by = b; } }
        if (bentEdge(b, c)) { const d = nrmX[b] * nrmX[c] + nrmY[b] * nrmY[c] + nrmZ[b] * nrmZ[c]; if (d < bestDot) { bestDot = d; bx = b; by = c; } }
        if (bentEdge(c, a)) { const d = nrmX[c] * nrmX[a] + nrmY[c] * nrmY[a] + nrmZ[c] * nrmZ[a]; if (d < bestDot) { bestDot = d; bx = c; by = a; } }
        if (bx < 0) { t++; continue; }
        x = bx; y = by;
      }
      bisect(x, y);
      bisects++;
    }
  };
  capacity?.check('turning-axis', face.id, nu); capacity?.check('turning-axis', face.id, nv); capacity?.check('turning-pairs', face.id, Math.max(0, nu - 1) * Math.max(0, nv - 1));
  let boundaryEdges = 0;
  for (const r of ringsUV) boundaryEdges += r.length;
  const bSeg = new Float64Array(boundaryEdges * 7);
  {
    let o = 0;
    for (const r of ringsUV) {
      const rn = r.length;
      for (let i = 0; i < rn; i++) {
        const A = r[i], B = r[(i + 1) % rn];
        const dx = B[0] - A[0], dy = B[1] - A[1], d2 = dx * dx + dy * dy;
        bSeg[o] = A[0]; bSeg[o + 1] = A[1]; bSeg[o + 2] = B[0]; bSeg[o + 3] = B[1];
        bSeg[o + 4] = dx; bSeg[o + 5] = dy; bSeg[o + 6] = d2 || 1;
        o += 7;
      }
    }
  }
  const cell = Math.min(Math.abs((U[1] - U[0]) * ku) / Math.max(nu, 1), Math.abs((V[1] - V[0]) * kv) / Math.max(nv, 1));
  const halfCell = 0.5 * cell;
  const minCell2 = halfCell * halfCell;
  const orientP = (a: number, b: number, px: number, py: number) => { const ax = sx[a], ay = sy[a]; return (sx[b] - ax) * (py - ay) - (sy[b] - ay) * (px - ax); };
  const thirdAt = (o: number, x: number, y: number) => { const v0 = triV[o], v1 = triV[o + 1]; return v0 !== x && v0 !== y ? v0 : v1 !== x && v1 !== y ? v1 : triV[o + 2]; };
  const legalize = (t: number, x: number, y: number, preparationDepth = 1): void => {
    capacity?.check('legalize-depth', face.id, preparationDepth);
    if (preparationDepth > 512) return;
    const o = across(t, x, y); if (o === undefined) return;
    const ot = t * 3, oo = o * 3;
    const m = thirdAt(ot, x, y), d = thirdAt(oo, x, y);
    const lxy = len2(x, y), lxy2 = lxy * lxy;
    if (incircle(x, y, m, d) <= 1e-9 * lxy2 * lxy2) return;
    triV[ot] = m; triV[ot + 1] = x; triV[ot + 2] = d;
    triV[oo] = d; triV[oo + 1] = y; triV[oo + 2] = m;
    adj.flipQuad(t, o, x, y, m, d);
    legalize(t, x, d, preparationDepth + 1); legalize(o, d, y, preparationDepth + 1);
  };
  let last = 0, locT = 0, locEdge = -1;
  const locate = (px: number, py: number): boolean => {
    const test = (t: number) => {
      const ot = t * 3, v0 = triV[ot], v1 = triV[ot + 1], v2 = triV[ot + 2];
      let edge = -1;
      for (let e = 0; e < 3; e++) {
        const a = e === 0 ? v0 : e === 1 ? v1 : v2;
        const b = e === 0 ? v1 : e === 1 ? v2 : v0;
        const o = orientP(a, b, px, py), scale = len2(a, b), eps = 1e-9 * scale * scale;
        if (o < -eps) return -2;
        if (o <= eps) edge = e;
      }
      return edge;
    };
    // Walk from the last triangle; fall back to a scan (the region need not be convex).
    let t = last;
    for (let k = 0; k < 4 * nTris; k++) {
      const r = test(t); if (r !== -2) { locT = t; locEdge = r; return true; }
      const ot = t * 3, v0 = triV[ot], v1 = triV[ot + 1], v2 = triV[ot + 2];
      let moved = false;
      for (let e = 0; e < 3 && !moved; e++) {
        const a = e === 0 ? v0 : e === 1 ? v1 : v2;
        const b = e === 0 ? v1 : e === 1 ? v2 : v0;
        if (orientP(a, b, px, py) < 0) { const o = across(t, a, b); if (o !== undefined) { t = o; moved = true; } }
      }
      if (!moved) break;
    }
    for (let k = 0; k < nTris; k++) { const r = test(k); if (r !== -2) { locT = k; locEdge = r; return true; } }
    return false;
  };
  if (nu > 1 || nv > 1) for (let i = 1; i < nu; i++) {
    const qu = spaced(U, i, nu), px = flip ? -(qu * ku) : qu * ku;
    for (let j = 1; j < nv; j++) {
      const qv = spaced(V, j, nv), py = qv * kv;
      let inside = false, tooClose = false;
      for (let o = 0; o < bSeg.length; o += 7) {
        const ax = bSeg[o], ay = bSeg[o + 1], bx = bSeg[o + 2], by = bSeg[o + 3], dx = bSeg[o + 4], dy = bSeg[o + 5];
        if ((ay > py) !== (by > py) && px < ax + dx * (py - ay) / dy) inside = !inside;
        const minX = ax < bx ? ax : bx, maxX = ax > bx ? ax : bx;
        if (px < minX - halfCell || px > maxX + halfCell) continue;
        const minY = ay < by ? ay : by, maxY = ay > by ? ay : by;
        if (py < minY - halfCell || py > maxY + halfCell) continue;
        const f = clamp(((px - ax) * dx + (py - ay) * dy) / bSeg[o + 6], 0, 1);
        const ex = ax + dx * f - px, ey = ay + dy * f - py;
        if (ex * ex + ey * ey < minCell2) { tooClose = true; break; }
      }
      if (!inside || tooClose) continue;
      if (!locate(px, py)) continue;
      const q: XY = [qu, qv];
      capacity?.check('face-points', face.id, pts.length + 1); const m = pts.length; atInto(qu, qv, _p0); pts.push(clone3(_p0)); uv.push(q); pushVert(m, _p0[0], _p0[1], _p0[2], qu, qv);
      const t = locT, ot = t * 3, a = triV[ot], b = triV[ot + 1], c = triV[ot + 2]; last = t;
      if (locEdge < 0) {
        capacity?.check('face-triangles', face.id, nTris + 2);
        unlink(t); triV[ot] = a; triV[ot + 1] = b; triV[ot + 2] = m; link(t);
        const t1 = pushTri(b, c, m); link(t1);
        const t2 = pushTri(c, a, m); link(t2);
        legalize(t, a, b); legalize(t1, b, c); legalize(t2, c, a);
      } else {
        const x = locEdge === 0 ? a : locEdge === 1 ? b : c;
        const y = locEdge === 0 ? b : locEdge === 1 ? c : a;
        const c2 = locEdge === 0 ? c : locEdge === 1 ? a : b;
        const o = across(t, x, y);
        if (o === undefined) { pts.pop(); uv.pop(); continue; }
        const oo = o * 3, d = thirdAt(oo, x, y);
        unlink(t); unlink(o);
        triV[ot] = x; triV[ot + 1] = m; triV[ot + 2] = c2;
        triV[oo] = y; triV[oo + 1] = m; triV[oo + 2] = d;
        link(t); link(o);
        capacity?.check('face-triangles', face.id, nTris + 2);
        const t1 = pushTri(m, y, c2); link(t1);
        const t2 = pushTri(m, x, d); link(t2);
        legalize(t, c2, x); legalize(t1, y, c2); legalize(o, d, y); legalize(t2, x, d);
      }
    }
  }
  refine(); flipAll(); refine();
  // Folds (FRk7, D180): Delaunay in the scaled (u, v) is not good in space where the surface's parameters crowd
  // unevenly (a SubD patch by an extraordinary vertex): a sliver there can lie across the surface, its facet's normal
  // far from the surface's at its corners (the pipe clamp's 88.6° fold). An interior edge whose two triangles' worse
  // facet is off the surface's normal by more than 1.5 steps is flipped when the flip is a triangulation (convex in
  // (u, v)) and its worse facet is nearer the surface: the display's folds go, the domain stays a triangulation.
  // (Facets wound counter-clockwise in the mirrored domain face along Su × Sv, or against it when mirrored.)
  {
    const sgn = flip ? -1 : 1;
    const count = nTris;
    const agree = new Float64Array(count);
    for (let t = 0; t < count; t++) {
      const o = t * 3;
      agree[t] = facetAgreementFlat(posX, posY, posZ, nrmX, nrmY, nrmZ, sgn, triV[o], triV[o + 1], triV[o + 2]);
    }
    const cosGuard = cosStep + 1e-12;
    let dirtyCur = new Uint8Array(count);
    let dirtyNext = new Uint8Array(count);
    dirtyCur.fill(1);
    let curMin = 0, curMax = count - 1, nextMin = count, nextMax = -1;
    const mark = (u: number | undefined, afterT: number) => {
      if (u === undefined) return;
      dirtyNext[u] = 1;
      if (u < nextMin) nextMin = u;
      if (u > nextMax) nextMax = u;
      if (u > afterT) {
        dirtyCur[u] = 1;
        if (u > curMax) curMax = u;
      }
    };
    for (let pass = 0, changed = true; changed && pass < 8; pass++) {
      changed = false;
      nextMin = count; nextMax = -1;
      for (let t = curMin; t <= curMax; t++) {
        if (dirtyCur[t] === 0) continue;
        dirtyCur[t] = 0;
        const ot = t * 3, t0 = triV[ot], t1 = triV[ot + 1], t2 = triV[ot + 2];
        const agT = agree[t];
        for (let e = 0; e < 3; e++) {
          const x = e === 0 ? t0 : e === 1 ? t1 : t2;
          const y = e === 0 ? t1 : e === 1 ? t2 : t0;
          const c = e === 0 ? t2 : e === 1 ? t0 : t1;
          const o = across(t, x, y);
          if (o === undefined || atPoleIdx(x) || atPoleIdx(y) || atPoleIdx(c)) continue;
          if (agT > cosGuard && agree[o] > cosGuard) continue;
          const oo = o * 3, o0 = triV[oo], o1 = triV[oo + 1], o2 = triV[oo + 2];
          const d = o0 !== x && o0 !== y ? o0 : o1 !== x && o1 !== y ? o1 : o2;
          if (atPoleIdx(d)) continue;
          const before = Math.min(
            facetAgreementFlat(posX, posY, posZ, nrmX, nrmY, nrmZ, sgn, x, y, c),
            facetAgreementFlat(posX, posY, posZ, nrmX, nrmY, nrmZ, sgn, y, x, d),
          );
          if (before >= cosStep) continue;
          const lcd = len2(c, d), lcd2 = lcd * lcd;
          if (orient(c, x, d) <= 1e-12 * lcd2 || orient(d, y, c) <= 1e-12 * lcd2) continue;
          const agNewT = facetAgreementFlat(posX, posY, posZ, nrmX, nrmY, nrmZ, sgn, c, x, d);
          const agNewO = facetAgreementFlat(posX, posY, posZ, nrmX, nrmY, nrmZ, sgn, d, y, c);
          if (!(Math.min(agNewT, agNewO) > before)) continue;
          triV[ot] = c; triV[ot + 1] = x; triV[ot + 2] = d;
          triV[oo] = d; triV[oo + 1] = y; triV[oo + 2] = c;
          adj.flipQuad(t, o, x, y, c, d);
          agree[t] = agNewT;
          agree[o] = agNewO;
          changed = true;
          mark(t, t);
          mark(o, t);
          mark(across(t, c, x), t);
          mark(across(t, x, d), t);
          mark(across(o, d, y), t);
          mark(across(o, y, c), t);
          break;
        }
      }
      if (!changed) break;
      const tmp = dirtyCur; dirtyCur = dirtyNext; dirtyNext = tmp;
      curMin = nextMin; curMax = nextMax;
    }
  }
  // (The boundary's own (u, v) back: the triangles were made on the snapped ring, and stay a triangulation of the ring
  // as inverted — their signed areas still sum to its area — so the quadrature's domain is the face's, not the snap's.)
  inverted.forEach((q, i) => { if (q) uv[i] = q; });
  // Counter-clockwise in (u, v) is along Su × Sv; wound for the outward normal.
  const keep = (isForward(face)) !== flip;
  const wound = new Array<[number, number, number]>(nTris);
  const outTris: [number, number, number][] = [];
  for (let t = 0; t < nTris; t++) {
    const o = t * 3, a = triV[o], b = keep ? triV[o + 1] : triV[o + 2], c = keep ? triV[o + 2] : triV[o + 1];
    const tri: [number, number, number] = [a, b, c];
    wound[t] = tri;
    if (pts[a] !== pts[b] && pts[b] !== pts[c] && pts[c] !== pts[a]) outTris.push(tri);
  }
  const nPts = pts.length;
  const normals = new Array<Point | null>(nPts);
  const smoothPoles: [Point, Point][] = [];
  if (hasPoles) {
    for (const q of poles) {
      const span = q.along === 0 ? U[1] - U[0] : V[1] - V[0], base = q.along === 0 ? U[0] : V[0];
      let mx = 0, my = 0, mz = 0, ok = true;
      const sn: Point[] = [];
      for (const f of [0.1, 0.35, 0.65, 0.9]) {
        const t = base + span * f;
        if (q.along === 0) normalInto(t, q.at, _n0); else normalInto(q.at, t, _n0);
        if (!(Math.hypot(_n0[0], _n0[1], _n0[2]) > 0.5)) { ok = false; break; }
        sn.push([_n0[0], _n0[1], _n0[2]]);
        mx += _n0[0]; my += _n0[1]; mz += _n0[2];
      }
      const ml = ok ? Math.hypot(mx, my, mz) : 0;
      if (ml > 0.5) {
        const mean: Point = [mx / ml, my / ml, mz / ml];
        if (sn.every(s => s[0] * mean[0] + s[1] * mean[1] + s[2] * mean[2] >= 1 - 1e-4)) smoothPoles.push([q.point, mean]);
      }
    }
  }
  const poleTol = 1e-9 * faceScale;
  for (let i = 0; i < nPts; i++) {
    normals[i] = !atPoleIdx(i) ? [nrmX[i], nrmY[i], nrmZ[i]]
      : (smoothPoles.find(([qp]) => dist(pts[i], qp) <= poleTol)?.[1] ?? null);
  }
  // (The surface's own normal at each point, along Su × Sv — unique G1 limit normal at smooth poles, null at C0 apexes.)
  return { pts, uv, domain: wound, tris: outTris, normals, boundaryCount: ringSizes.reduce((a, b) => a + b, 0) };
}
/** A facet's agreement with its surface (FRk7, D180): its unit normal, signed by the winding, against its corners' mean normal. */
function facetAgreementFlat(
  posX: Float64Array, posY: Float64Array, posZ: Float64Array,
  nrmX: Float64Array, nrmY: Float64Array, nrmZ: Float64Array,
  sgn: number, a: number, b: number, c: number,
): number {
  const ax = posX[a], ay = posY[a], az = posZ[a];
  const ux = posX[b] - ax, uy = posY[b] - ay, uz = posZ[b] - az;
  const vx = posX[c] - ax, vy = posY[c] - ay, vz = posZ[c] - az;
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz);
  const mx = nrmX[a] + nrmX[b] + nrmX[c], my = nrmY[a] + nrmY[b] + nrmY[c], mz = nrmZ[a] + nrmZ[b] + nrmZ[c], m = Math.hypot(mx, my, mz);
  return l > 0 && m > 0 ? sgn * (nx * mx + ny * my + nz * mz) / (l * m) : -1;
}
/** x + h·(span) inside [lo, hi], or x − h·(span) at the upper end. */
export const inward = (x: number, [lo, hi]: readonly [number, number], h: number) => x + h * (hi - lo) <= hi ? x + h * (hi - lo) : x - h * (hi - lo);
