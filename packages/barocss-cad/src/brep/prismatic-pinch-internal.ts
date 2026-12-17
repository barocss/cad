// Internal 2D prismatic region containment, spatial point indexing, and non-manifold pinch classification (#4618).
// Distinguishes D195 curved G1 internal-tangency crescents from polygonal/sharp-corner boundary pinches.
import {
  curveTolerance,
  pointInPolygon,
  sampleRing,
  segAt,
  segDistance,
  segEnd,
  segStart,
  type CurveRegion2,
  type CurveSegment2,
  type XY,
} from './curved-arrangement.js';
import type { PrismaticSolid } from './prismatic-solid.js';

export interface RingInCache {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  circle?: { cx: number; cy: number; rIn2: number; rOut2: number };
  poly?: XY[];
}

const ringInCache = new WeakMap<readonly CurveSegment2[], RingInCache>();

export function ringCacheOf(ring: readonly CurveSegment2[]): RingInCache {
  let cached = ringInCache.get(ring);
  if (cached) return cached;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let poly: XY[] | undefined;
  let circle: { cx: number; cy: number; rIn2: number; rOut2: number } | undefined;
  let hasCurve = false;
  if (ring.length === 1 || ring.length === 2) {
    const s0 = ring[0];
    if (s0.kind === 'arc') {
      let ok = true, sweepSum = s0.sweep;
      const cx = s0.c[0], cy = s0.c[1], r = s0.r;
      for (let i = 1; i < ring.length; i++) {
        const si = ring[i];
        if (si.kind !== 'arc' || si.c[0] !== cx || si.c[1] !== cy || si.r !== r) { ok = false; break; }
        sweepSum += si.sweep;
      }
      if (ok && r > 0 && Math.abs(Math.abs(sweepSum) - 2 * Math.PI) < 1e-9) {
        // Inscribed 1,440-gon apothem is r * cos(pi / 1440) = 0.99999762 * r;
        // points strictly inside r * 0.99999 or strictly outside r * 1.00001 are exact without sampling.
        const rIn = r * 0.99999, rOut = r * 1.00001;
        circle = { cx, cy, rIn2: rIn * rIn, rOut2: rOut * rOut };
      }
    }
  }
  for (let i = 0; i < ring.length; i++) {
    const s = ring[i];
    if (s.kind === 'line') {
      const ax = s.a[0], ay = s.a[1], bx = s.b[0], by = s.b[1];
      if (ax < minX) minX = ax; if (ax > maxX) maxX = ax;
      if (bx < minX) minX = bx; if (bx > maxX) maxX = bx;
      if (ay < minY) minY = ay; if (ay > maxY) maxY = ay;
      if (by < minY) minY = by; if (by > maxY) maxY = by;
    } else if (s.kind === 'arc') {
      const cx = s.c[0], cy = s.c[1], r = s.r;
      if (cx - r < minX) minX = cx - r; if (cx + r > maxX) maxX = cx + r;
      if (cy - r < minY) minY = cy - r; if (cy + r > maxY) maxY = cy + r;
    } else {
      hasCurve = true;
      break;
    }
  }
  if (hasCurve) {
    poly = sampleRing(ring, Math.PI / 720);
    minX = Infinity; minY = Infinity; maxX = -Infinity; maxY = -Infinity;
    for (let i = 0; i < poly.length; i++) {
      const x = poly[i][0], y = poly[i][1];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  cached = { minX, minY, maxX, maxY, circle, poly };
  ringInCache.set(ring, cached);
  return cached;
}

export function pointInCachedRing(p: XY, ring: readonly CurveSegment2[]): boolean {
  const c = ringCacheOf(ring);
  const px = p[0], py = p[1];
  if (px < c.minX || px > c.maxX || py < c.minY || py > c.maxY) return false;
  const circ = c.circle;
  if (circ) {
    const dx = px - circ.cx, dy = py - circ.cy, d2 = dx * dx + dy * dy;
    if (d2 < circ.rIn2) return true;
    if (d2 > circ.rOut2) return false;
  }
  return pointInPolygon(p, c.poly ??= sampleRing(ring, Math.PI / 720));
}

export const inRegion = (p: XY, r: CurveRegion2): boolean =>
  pointInCachedRing(p, r.outer) && !r.holes.some(h => pointInCachedRing(p, h));

/** The share of 16 points on a circle of radius rho about p that lie in the region. */
export function materialAround(region: CurveRegion2, p: XY, rho: number): number {
  let n = 0;
  for (let k = 0; k < 16; k++) {
    const a = ((k + 0.5) * Math.PI) / 8;
    if (inRegion([p[0] + rho * Math.cos(a), p[1] + rho * Math.sin(a)], region)) n++;
  }
  return n / 16;
}

const PS_GRID_BIAS = 33554432;
export const PS_GRID_STRIDE = 67108864;
const PS_SMI_BIAS = 16384;

function hypotWithin2(dx: number, dy: number, eps: number): boolean {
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

export class PointSet {
  readonly points: XY[] = [];
  private readonly smiGrid = new Map<number, number>();
  private readonly grid = new Map<number, number>();
  private readonly fallbackGrid = new Map<string, number>();
  private readonly overflow: number[][] = [];
  private readonly cell: number;
  constructor(readonly eps: number) { this.cell = eps * 64; }
  private findRaw(raw: number | undefined, px: number, py: number): number {
    if (raw === undefined) return -1;
    const pts = this.points, eps = this.eps;
    if (raw >= 0) {
      const q = pts[raw];
      return hypotWithin2(q[0] - px, q[1] - py, eps) ? raw : -1;
    }
    const g = this.overflow[-raw - 1];
    for (let k = 0; k < g.length; k++) {
      const v = g[k], q = pts[v];
      if (hypotWithin2(q[0] - px, q[1] - py, eps)) return v;
    }
    return -1;
  }
  private putSmi(key: number, v: number): void {
    const prev = this.smiGrid.get(key);
    if (prev === undefined) { this.smiGrid.set(key, v); return; }
    if (prev >= 0) { this.smiGrid.set(key, -(this.overflow.length + 1)); this.overflow.push([prev, v]); }
    else this.overflow[-prev - 1].push(v);
  }
  private putBig(key: number, v: number): void {
    const prev = this.grid.get(key);
    if (prev === undefined) { this.grid.set(key, v); return; }
    if (prev >= 0) { this.grid.set(key, -(this.overflow.length + 1)); this.overflow.push([prev, v]); }
    else this.overflow[-prev - 1].push(v);
  }
  private putFallback(key: string, v: number): void {
    const prev = this.fallbackGrid.get(key);
    if (prev === undefined) { this.fallbackGrid.set(key, v); return; }
    if (prev >= 0) { this.fallbackGrid.set(key, -(this.overflow.length + 1)); this.overflow.push([prev, v]); }
    else this.overflow[-prev - 1].push(v);
  }
  find(p: XY): number {
    const px = p[0], py = p[1], cell = this.cell, r = 2 * this.eps;
    const gx = Math.floor(px / cell), gy = Math.floor(py / cell);
    const x0 = px - gx * cell <= r ? -1 : 0, x1 = (gx + 1) * cell - px <= r ? 1 : 0;
    const y0 = py - gy * cell <= r ? -1 : 0, y1 = (gy + 1) * cell - py <= r ? 1 : 0;
    if (x0 === 0 && x1 === 0 && y0 === 0 && y1 === 0 && gx >= -PS_SMI_BIAS && gx < PS_SMI_BIAS && gy >= -PS_SMI_BIAS && gy < PS_SMI_BIAS) {
      return this.findRaw(this.smiGrid.get(((gx + PS_SMI_BIAS) << 15) | (gy + PS_SMI_BIAS)), px, py);
    }
    if (gx + x0 >= -PS_SMI_BIAS && gx + x1 < PS_SMI_BIAS && gy + y0 >= -PS_SMI_BIAS && gy + y1 < PS_SMI_BIAS) {
      for (let i = x0; i <= x1; i++) {
        const bx = (gx + i + PS_SMI_BIAS) << 15;
        for (let j = y0; j <= y1; j++) {
          const hit = this.findRaw(this.smiGrid.get(bx | (gy + j + PS_SMI_BIAS)), px, py);
          if (hit >= 0) return hit;
        }
      }
      return -1;
    }
    for (let i = x0; i <= x1; i++) {
      const cx = gx + i;
      for (let j = y0; j <= y1; j++) {
        const cy = gy + j;
        const raw = (cx >= -PS_SMI_BIAS && cx < PS_SMI_BIAS && cy >= -PS_SMI_BIAS && cy < PS_SMI_BIAS)
          ? this.smiGrid.get(((cx + PS_SMI_BIAS) << 15) | (cy + PS_SMI_BIAS))
          : (cx >= -PS_GRID_BIAS && cx < PS_GRID_BIAS && cy >= -PS_GRID_BIAS && cy < PS_GRID_BIAS)
            ? this.grid.get((cx + PS_GRID_BIAS) * PS_GRID_STRIDE + (cy + PS_GRID_BIAS))
            : this.fallbackGrid.get(cx + ',' + cy);
        const hit = this.findRaw(raw, px, py);
        if (hit >= 0) return hit;
      }
    }
    return -1;
  }
  add(p: XY): number {
    const px = p[0], py = p[1], cell = this.cell, r = 2 * this.eps;
    const gx = Math.floor(px / cell), gy = Math.floor(py / cell);
    const x0 = px - gx * cell <= r ? -1 : 0, x1 = (gx + 1) * cell - px <= r ? 1 : 0;
    const y0 = py - gy * cell <= r ? -1 : 0, y1 = (gy + 1) * cell - py <= r ? 1 : 0;
    const pts = this.points;
    if (x0 === 0 && x1 === 0 && y0 === 0 && y1 === 0 && gx >= -PS_SMI_BIAS && gx < PS_SMI_BIAS && gy >= -PS_SMI_BIAS && gy < PS_SMI_BIAS) {
      const key = ((gx + PS_SMI_BIAS) << 15) | (gy + PS_SMI_BIAS);
      const raw = this.smiGrid.get(key);
      if (raw !== undefined) {
        const hit = this.findRaw(raw, px, py);
        if (hit >= 0) return hit;
        const v = pts.length; pts.push([px, py]);
        if (raw >= 0) { this.smiGrid.set(key, -(this.overflow.length + 1)); this.overflow.push([raw, v]); }
        else this.overflow[-raw - 1].push(v);
        return v;
      }
      const v = pts.length; pts.push([px, py]); this.smiGrid.set(key, v); return v;
    }
    const f = this.find(p); if (f >= 0) return f;
    const v = pts.length;
    pts.push([px, py]);
    if (gx >= -PS_SMI_BIAS && gx < PS_SMI_BIAS && gy >= -PS_SMI_BIAS && gy < PS_SMI_BIAS) {
      this.putSmi(((gx + PS_SMI_BIAS) << 15) | (gy + PS_SMI_BIAS), v);
    } else if (gx >= -PS_GRID_BIAS && gx < PS_GRID_BIAS && gy >= -PS_GRID_BIAS && gy < PS_GRID_BIAS) {
      this.putBig((gx + PS_GRID_BIAS) * PS_GRID_STRIDE + (gy + PS_GRID_BIAS), v);
    } else {
      this.putFallback(gx + ',' + gy, v);
    }
    return v;
  }
}

function unitTangentAtPoint(seg: CurveSegment2, pt: XY): XY | null {
  if (seg.kind === 'line') {
    const dx = seg.b[0] - seg.a[0], dy = seg.b[1] - seg.a[1];
    const m = Math.hypot(dx, dy);
    return m > 1e-12 ? [dx / m, dy / m] : null;
  }
  if (seg.kind === 'arc') {
    const rx = pt[0] - seg.c[0], ry = pt[1] - seg.c[1];
    const m = Math.hypot(rx, ry);
    return m > 1e-12 ? [-ry / m, rx / m] : null;
  }
  const s0 = segStart(seg), s1 = segEnd(seg);
  const d0 = Math.hypot(pt[0] - s0[0], pt[1] - s0[1]);
  const d1 = Math.hypot(pt[0] - s1[0], pt[1] - s1[1]);
  const du = 1e-5;
  const pA = d0 <= d1 ? segAt(seg, 0) : segAt(seg, 1 - du);
  const pB = d0 <= d1 ? segAt(seg, du) : segAt(seg, 1);
  const dx = pB[0] - pA[0], dy = pB[1] - pA[1];
  const m = Math.hypot(dx, dy);
  return m > 1e-12 ? [dx / m, dy / m] : null;
}

/**
 * True iff a self-pinch point `pt` on `region` is a genuine D195 curved G1 internal-tangency crescent:
 * at least one incident segment is curved (`arc` or `curve`) AND every segment touching `pt` shares a
 * single collinear tangent line `±T` (rejecting polygonal corner-on-wall and corner-on-curve pinches, #4618).
 */
export function isTangentCrescentPinchAt(region: CurveRegion2, pt: XY, tol: number): boolean {
  const reach = Math.max(4 * tol, 1e-7);
  const rings = [region.outer, ...region.holes];
  let hasCurved = false;
  let refT: XY | null = null;
  let hits = 0;

  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri];
    for (let si = 0; si < ring.length; si++) {
      const seg = ring[si];
      const a = segStart(seg), b = segEnd(seg);
      const touchesEnd =
        Math.hypot(pt[0] - a[0], pt[1] - a[1]) <= reach
        || Math.hypot(pt[0] - b[0], pt[1] - b[1]) <= reach;
      const touches = touchesEnd || segDistance(seg, pt) <= reach;
      if (!touches) continue;
      hits++;
      if (seg.kind !== 'line') hasCurved = true;
      const t = unitTangentAtPoint(seg, pt);
      if (!t) return false;
      if (!refT) {
        refT = t;
      } else if (Math.abs(t[0] * refT[1] - t[1] * refT[0]) > 1e-3) {
        return false;
      }
    }
  }
  return hits >= 2 && hasCurved;
}

function regionHasNonCrescentPinch(region: CurveRegion2, tol: number, rho: number): boolean {
  const pts = new PointSet(Math.max(2 * tol, 1e-8));
  const visitCounts: number[] = [];
  const innerCounts: number[] = [];
  const rings = [region.outer, ...region.holes];

  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri];
    const isInner = ri > 0;
    for (let si = 0; si < ring.length; si++) {
      const idx = pts.add(segStart(ring[si]));
      while (visitCounts.length <= idx) {
        visitCounts.push(0);
        innerCounts.push(0);
      }
      visitCounts[idx]++;
      if (isInner) innerCounts[idx]++;
    }
  }

  for (let idx = 0; idx < pts.points.length; idx++) {
    const p = pts.points[idx];
    let pinched = visitCounts[idx] > 1;
    if (!pinched) {
      // Also detect a ring vertex touching the unsplit interior of another segment in the same region.
      const reach = Math.max(2 * tol, 1e-8);
      const endSkip = Math.max(4 * tol, 2e-8);
      for (let ri = 0; ri < rings.length && !pinched; ri++) {
        const ring = rings[ri];
        for (let si = 0; si < ring.length; si++) {
          const seg = ring[si];
          const a = segStart(seg), b = segEnd(seg);
          if (Math.hypot(p[0] - a[0], p[1] - a[1]) <= endSkip || Math.hypot(p[0] - b[0], p[1] - b[1]) <= endSkip) {
            continue;
          }
          if (segDistance(seg, p) <= reach) {
            pinched = true;
            break;
          }
        }
      }
    }
    if (!pinched) continue;
    if (
      innerCounts[idx] >= 2
      || materialAround(region, p, rho) >= 0.5
      || !isTangentCrescentPinchAt(region, p, tol)
    ) {
      return true;
    }
  }
  return false;
}

/** True iff any slab region in `solid` contains a non-manifold boundary pinch that is not a D195 crescent (#4618). */
export function hasNonCrescentPinchRegion(solid: PrismaticSolid): boolean {
  if (solid.slabs.length === 0) return false;
  const rings = solid.slabs.flatMap(s => s.regions.flatMap(r => [r.outer, ...r.holes]));
  if (rings.length === 0) return false;
  const tol = curveTolerance(rings);
  let extent = 1;
  for (let i = 0; i < rings.length; i++) {
    const c = ringCacheOf(rings[i]);
    if (Number.isFinite(c.minX)) {
      extent = Math.max(extent, Math.abs(c.minX), Math.abs(c.maxX), Math.abs(c.minY), Math.abs(c.maxY));
    }
  }
  const rho = Math.max(1e-4 * extent, 1e3 * tol);
  for (let si = 0; si < solid.slabs.length; si++) {
    const regs = solid.slabs[si].regions;
    for (let ri = 0; ri < regs.length; ri++) {
      if (regionHasNonCrescentPinch(regs[ri], tol, rho)) return true;
    }
  }
  return false;
}
