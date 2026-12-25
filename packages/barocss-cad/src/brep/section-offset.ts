// Inward offset (erosion) of a line + arc section by a wall thickness, exactly: the section less the
// union of every boundary segment swept by a disc of that radius (a capsule for a line, an annular
// band with round ends for an arc). Inside corners come out sharp, outside ones (reflex corners of the
// section) round, and walls thinner than twice the thickness close, as an offset should.
//
// Open segments (the wall removed there) are not swept; the section is instead grown past them, so
// the eroded section runs through them.
import { booleanCurveRegions, type CurveRegion2, type CurveSegment2, type XY } from './curved-arrangement.js';
import { clamp, len2 } from '../core/vec3.js';

const TAU = 2 * Math.PI;
const at = (c: XY, r: number, a: number): XY => [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)];
const circle = (c: XY, r: number, tag: string): CurveSegment2[] => [{ kind: 'arc', c, r, t0: 0, sweep: TAU, tag }];

type LineOrArc = Extract<CurveSegment2, { kind: 'line' } | { kind: 'arc' }>;
interface Box2 { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number }

const segLen = (g: LineOrArc): number => g.kind === 'line' ? Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1]) : Math.abs(g.sweep) * g.r;

function segTangent(g: LineOrArc, atEnd: boolean): XY {
  if (g.kind === 'line') {
    const dx = g.b[0] - g.a[0], dy = g.b[1] - g.a[1], l = Math.hypot(dx, dy);
    return l > 1e-15 ? [dx / l, dy / l] : [1, 0];
  }
  const a = atEnd ? g.t0 + g.sweep : g.t0;
  const s = g.sweep >= 0 ? 1 : -1;
  return [-s * Math.sin(a), s * Math.cos(a)];
}

function segPointAt(g: LineOrArc, u: number): XY {
  if (g.kind === 'line') return [g.a[0] + (g.b[0] - g.a[0]) * u, g.a[1] + (g.b[1] - g.a[1]) * u];
  return at(g.c, g.r, g.t0 + g.sweep * u);
}

function segBox(g: LineOrArc): Box2 {
  if (g.kind === 'line') {
    return {
      minX: Math.min(g.a[0], g.b[0]),
      minY: Math.min(g.a[1], g.b[1]),
      maxX: Math.max(g.a[0], g.b[0]),
      maxY: Math.max(g.a[1], g.b[1]),
    };
  }
  const p0 = at(g.c, g.r, g.t0), p1 = at(g.c, g.r, g.t0 + g.sweep);
  let minX = Math.min(p0[0], p1[0]), maxX = Math.max(p0[0], p1[0]);
  let minY = Math.min(p0[1], p1[1]), maxY = Math.max(p0[1], p1[1]);
  const sweepAbs = Math.abs(g.sweep);
  const start = g.sweep >= 0 ? g.t0 : g.t0 + g.sweep;
  for (let k = 0; k < 4; k++) {
    const card = (k * Math.PI) / 2;
    const rel = (((card - start) % TAU) + TAU) % TAU;
    if (rel <= sweepAbs + 1e-12) {
      const p = at(g.c, g.r, card);
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
  }
  return { minX, minY, maxX, maxY };
}

const boxesOverlap = (a: Box2, b: Box2, pad: number): boolean =>
  a.minX <= b.maxX + pad && a.maxX >= b.minX - pad && a.minY <= b.maxY + pad && a.maxY >= b.minY - pad;

function pointToSegDist(p: XY, g: LineOrArc): number {
  if (g.kind === 'line') {
    const dx = g.b[0] - g.a[0], dy = g.b[1] - g.a[1], l2 = dx * dx + dy * dy;
    if (l2 <= 1e-24) return Math.hypot(p[0] - g.a[0], p[1] - g.a[1]);
    const u = clamp(((p[0] - g.a[0]) * dx + (p[1] - g.a[1]) * dy) / l2, 0, 1);
    return Math.hypot(p[0] - (g.a[0] + u * dx), p[1] - (g.a[1] + u * dy));
  }
  const a = Math.atan2(p[1] - g.c[1], p[0] - g.c[0]);
  const sweepAbs = Math.abs(g.sweep);
  const start = g.sweep >= 0 ? g.t0 : g.t0 + g.sweep;
  const rel = (((a - start) % TAU) + TAU) % TAU;
  if (rel <= sweepAbs + 1e-9) return Math.abs(Math.hypot(p[0] - g.c[0], p[1] - g.c[1]) - g.r);
  const p0 = at(g.c, g.r, g.t0), p1 = at(g.c, g.r, g.t0 + g.sweep);
  return Math.min(Math.hypot(p[0] - p0[0], p[1] - p0[1]), Math.hypot(p[0] - p1[0], p[1] - p1[1]));
}

function ringSignedArea(ring: readonly LineOrArc[]): number {
  let twice = 0;
  for (const g of ring) {
    const p0 = segPointAt(g, 0), p1 = segPointAt(g, 1);
    twice += p0[0] * p1[1] - p0[1] * p1[0];
    if (g.kind === 'arc') twice += g.r * g.r * (g.sweep - Math.sin(g.sweep));
  }
  return 0.5 * twice;
}

function pointInRing(p: XY, ring: readonly LineOrArc[]): boolean {
  let winding = 0;
  for (const g of ring) {
    const steps = g.kind === 'line' ? 1 : Math.max(2, Math.ceil(Math.abs(g.sweep) / (Math.PI / 8)));
    let prev = segPointAt(g, 0);
    for (let k = 1; k <= steps; k++) {
      const cur = segPointAt(g, k / steps);
      if (prev[1] <= p[1]) {
        if (cur[1] > p[1] && (cur[0] - prev[0]) * (p[1] - prev[1]) - (p[0] - prev[0]) * (cur[1] - prev[1]) > 0) winding++;
      } else {
        if (cur[1] <= p[1] && (cur[0] - prev[0]) * (p[1] - prev[1]) - (p[0] - prev[0]) * (cur[1] - prev[1]) < 0) winding--;
      }
      prev = cur;
    }
  }
  return winding !== 0;
}

function segsCloseOrIntersect(a: LineOrArc, b: LineOrArc, tol: number): boolean {
  const sampleCount = (g: LineOrArc) => g.kind === 'line' ? 2 : Math.max(3, Math.ceil(Math.abs(g.sweep) / (Math.PI / 6)));
  const na = sampleCount(a), nb = sampleCount(b);
  for (let i = 0; i <= na; i++) if (pointToSegDist(segPointAt(a, i / na), b) <= tol) return true;
  for (let i = 0; i <= nb; i++) if (pointToSegDist(segPointAt(b, i / nb), a) <= tol) return true;
  // Exact line-line, line-arc, arc-arc intersection check for crossing segments.
  if (a.kind === 'line' && b.kind === 'line') {
    const ux = a.b[0] - a.a[0], uy = a.b[1] - a.a[1], vx = b.b[0] - b.a[0], vy = b.b[1] - b.a[1];
    const det = ux * vy - uy * vx;
    if (Math.abs(det) > 1e-12) {
      const wx = b.a[0] - a.a[0], wy = b.a[1] - a.a[1];
      const s = (wx * vy - wy * vx) / det, u = (wx * uy - wy * ux) / det;
      if (s >= -1e-9 && s <= 1 + 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) return true;
    }
  } else if (a.kind === 'arc' && b.kind === 'arc') {
    const dx = b.c[0] - a.c[0], dy = b.c[1] - a.c[1], d = Math.hypot(dx, dy);
    if (d > 1e-12 && d <= a.r + b.r + tol && d >= Math.abs(a.r - b.r) - tol) {
      const ex = (a.r * a.r - b.r * b.r + d * d) / (2 * d);
      const h2 = Math.max(0, a.r * a.r - ex * ex);
      const h = Math.sqrt(h2), ux = dx / d, uy = dy / d;
      const mx = a.c[0] + ex * ux, my = a.c[1] + ex * uy;
      for (const sgn of [-1, 1]) {
        const pt: XY = [mx - sgn * h * uy, my + sgn * h * ux];
        if (pointToSegDist(pt, a) <= tol && pointToSegDist(pt, b) <= tol) return true;
      }
    }
  } else {
    const ln = a.kind === 'line' ? a : (b as Extract<LineOrArc, { kind: 'line' }>);
    const ar = a.kind === 'arc' ? a : (b as Extract<LineOrArc, { kind: 'arc' }>);
    const dx = ln.b[0] - ln.a[0], dy = ln.b[1] - ln.a[1], l2 = dx * dx + dy * dy;
    if (l2 > 1e-24) {
      const fx = ln.a[0] - ar.c[0], fy = ln.a[1] - ar.c[1];
      const B = 2 * (fx * dx + fy * dy), C = fx * fx + fy * fy - ar.r * ar.r;
      const disc = B * B - 4 * l2 * C;
      if (disc >= 0) {
        const sq = Math.sqrt(disc);
        for (const sgn of [-1, 1]) {
          const u = (-B + sgn * sq) / (2 * l2);
          if (u >= -1e-9 && u <= 1 + 1e-9) {
            const pt: XY = [ln.a[0] + u * dx, ln.a[1] + u * dy];
            if (pointToSegDist(pt, ar) <= tol) return true;
          }
        }
      }
    }
  }
  return false;
}

/**
 * Exact O(N) analytic inner offset for G1-smooth closed line/arc sections (e.g. ellipses, closed splines, slots)
 * when no wall segment is open and the inward offset stays strictly simple with full `t` clearance.
 * Returns null whenever any corner is sharp, an arc radius collapses (`r <= t`), or opposite walls pinch.
 */
function tryDirectSmoothErode(
  regions: readonly CurveRegion2[],
  t: number,
  open: (tag: string | undefined) => boolean,
  wallTag: (tag: string | undefined) => string,
  tol: number,
): CurveRegion2[] | null {
  if (!regions.length) return null;
  const minSeg = Math.max(tol * 10, 1e-4);
  const joinTol = Math.max(tol * 20, 1e-5);
  const clearTol = t - Math.max(1e-4, 1e-4 * t, tol * 10);
  const outRegions: CurveRegion2[] = [];

  for (const reg of regions) {
    const origRings = [reg.outer, ...reg.holes];
    const origLA: LineOrArc[][] = [];
    let totalSegs = 0;
    for (const ring of origRings) {
      if (ring.length < 2) return null;
      const la: LineOrArc[] = [];
      for (const g of ring) {
        if (open(g.tag)) return null;
        if (g.kind !== 'line' && g.kind !== 'arc') return null;
        if (g.kind === 'arc' && Math.abs(g.sweep) >= TAU - 1e-9) return null;
        la.push(g);
      }
      origLA.push(la);
      totalSegs += la.length;
    }
    // Only worth the fast path when there are enough curved segments to matter (e.g. >= 6).
    if (totalSegs < 6) return null;

    const offsetRings: LineOrArc[][] = [];
    for (let ri = 0; ri < origLA.length; ri++) {
      const ring = origLA[ri];
      const off: LineOrArc[] = [];
      for (let i = 0; i < ring.length; i++) {
        const g = ring[i];
        const tag = wallTag(g.tag);
        if (g.kind === 'line') {
          const dx = g.b[0] - g.a[0], dy = g.b[1] - g.a[1], l = Math.hypot(dx, dy);
          if (!(l > minSeg)) return null;
          const nx = -dy / l, ny = dx / l;
          off.push({ kind: 'line', a: [g.a[0] + t * nx, g.a[1] + t * ny], b: [g.b[0] + t * nx, g.b[1] + t * ny], tag });
        } else {
          // Material lies left of every oriented segment: CCW arc shrinks by t, CW arc expands by t.
          const rOff = g.sweep >= 0 ? g.r - t : g.r + t;
          if (!(rOff > Math.max(tol * 20, 1e-3))) return null;
          const seg: LineOrArc = { kind: 'arc', c: g.c, r: rOff, t0: g.t0, sweep: g.sweep, tag };
          if (!(segLen(seg) > minSeg)) return null;
          off.push(seg);
        }
      }
      // Verify G1 continuity (endpoints match seamlessly with no sharp corner gap or overlap).
      for (let i = 0; i < off.length; i++) {
        const prev = off[i], next = off[(i + 1) % off.length];
        const pEnd = segPointAt(prev, 1), pStart = segPointAt(next, 0);
        if (Math.hypot(pEnd[0] - pStart[0], pEnd[1] - pStart[1]) > joinTol) return null;
        const tPrev = segTangent(prev, true), tNext = segTangent(next, false);
        if (tPrev[0] * tNext[0] + tPrev[1] * tNext[1] < 1 - 1e-4) return null;
      }
      const area = ringSignedArea(off);
      if (ri === 0 ? !(area > tol * tol) : !(area < -tol * tol)) return null;
      offsetRings.push(off);
    }

    // Build flat segment + AABB lists for fast non-intersection and clearance validation.
    const origSegs: LineOrArc[] = [];
    const origBoxes: Box2[] = [];
    for (const r of origLA) for (const g of r) { origSegs.push(g); origBoxes.push(segBox(g)); }

    const offEntries: { seg: LineOrArc; box: Box2; ringIdx: number; segIdx: number; ringLen: number }[] = [];
    for (let ri = 0; ri < offsetRings.length; ri++) {
      const r = offsetRings[ri];
      for (let si = 0; si < r.length; si++) {
        offEntries.push({ seg: r[si], box: segBox(r[si]), ringIdx: ri, segIdx: si, ringLen: r.length });
      }
    }

    // 1. Check strict non-self-intersection across all offset rings (skip only immediate ring neighbors).
    const sepTol = Math.max(tol * 4, 1e-6);
    for (let i = 0; i < offEntries.length; i++) {
      const A = offEntries[i];
      for (let j = i + 1; j < offEntries.length; j++) {
        const B = offEntries[j];
        if (A.ringIdx === B.ringIdx) {
          const diff = (B.segIdx - A.segIdx + A.ringLen) % A.ringLen;
          if (diff <= 1 || diff >= A.ringLen - 1) continue;
        }
        if (!boxesOverlap(A.box, B.box, sepTol)) continue;
        if (segsCloseOrIntersect(A.seg, B.seg, sepTol)) return null;
      }
    }

    // 2. Verify every offset segment maintains full >= t clearance from the entire original boundary.
    for (const E of offEntries) {
      const samples = [segPointAt(E.seg, 0), segPointAt(E.seg, 0.25), segPointAt(E.seg, 0.5), segPointAt(E.seg, 0.75)];
      for (let k = 0; k < origSegs.length; k++) {
        if (!boxesOverlap(E.box, origBoxes[k], t + 1e-4)) continue;
        for (const sp of samples) {
          if (pointToSegDist(sp, origSegs[k]) < clearTol) return null;
        }
      }
    }

    // 3. Verify containment: outer offset inside original outer; every offset hole inside offset outer and outside original holes.
    const outerSample = segPointAt(offsetRings[0][0], 0.5);
    if (!pointInRing(outerSample, origLA[0])) return null;
    for (let ri = 1; ri < origLA.length; ri++) {
      if (pointInRing(outerSample, origLA[ri])) return null;
    }
    for (let ri = 1; ri < offsetRings.length; ri++) {
      const holeSample = segPointAt(offsetRings[ri][0], 0.5);
      if (!pointInRing(holeSample, offsetRings[0])) return null;
      for (let rj = 1; rj < offsetRings.length; rj++) {
        if (rj !== ri && pointInRing(holeSample, offsetRings[rj])) return null;
      }
    }

    outRegions.push({ outer: offsetRings[0], holes: offsetRings.slice(1) });
  }

  return outRegions;
}

/** Balanced binary-tree union for large swept sets (>16); preserves exact bit-order for small profiles. */
function unionRegionsBalanced(shapes: readonly (readonly (readonly CurveSegment2[])[])[], tol: number): CurveRegion2[] {
  if (!shapes.length) return [];
  if (shapes.length <= 16) {
    let acc: CurveRegion2[] = [];
    for (const s of shapes) {
      const piece = booleanCurveRegions(s, [], 'union', tol);
      acc = acc.length ? booleanCurveRegions(ringsOf(acc), ringsOf(piece), 'union', tol) : piece;
    }
    return acc;
  }
  let level: CurveRegion2[][] = shapes.map(s => booleanCurveRegions(s, [], 'union', tol));
  while (level.length > 1) {
    const next: CurveRegion2[][] = [];
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 < level.length) {
        next.push(booleanCurveRegions(ringsOf(level[i]), ringsOf(level[i + 1]), 'union', tol));
      } else {
        next.push(level[i]);
      }
    }
    level = next;
  }
  return level[0];
}

/** Whether two consecutive line/arc segments meet with G1-smooth tangent (no vertex disc needed). */
function smoothJoint(prev: CurveSegment2, next: CurveSegment2): boolean {
  if ((prev.kind !== 'line' && prev.kind !== 'arc') || (next.kind !== 'line' && next.kind !== 'arc')) return false;
  const pEnd = endOf(prev), pStart = startOf(next);
  if (Math.hypot(pEnd[0] - pStart[0], pEnd[1] - pStart[1]) > 1e-6) return false;
  const t0 = segTangent(prev, true), t1 = segTangent(next, false);
  return Math.abs(t0[0] * t1[1] - t0[1] * t1[0]) <= 1e-6 && t0[0] * t1[0] + t0[1] * t1[1] > 0.999999;
}

/** A line swept by a disc: two offset lines and two half circles, counter-clockwise. */
function capsule(a: XY, b: XY, t: number, tag: string): CurveSegment2[] {
  const d: XY = [b[0] - a[0], b[1] - a[1]], l = len2(d), n: XY = [-d[1] / l, d[0] / l], ang = Math.atan2(n[1], n[0]);
  const p = (q: XY, s: number): XY => [q[0] + n[0] * t * s, q[1] + n[1] * t * s];
  return [
    { kind: 'line', a: p(a, -1), b: p(b, -1), tag }, { kind: 'arc', c: b, r: t, t0: ang + Math.PI, sweep: Math.PI, tag },
    { kind: 'line', a: p(b, 1), b: p(a, 1), tag }, { kind: 'arc', c: a, r: t, t0: ang, sweep: Math.PI, tag },
  ];
}
/** An arc swept by a disc: the band between radii r ∓ t (a sector to the centre when r ≤ t), counter-clockwise. */
function band(g: Extract<CurveSegment2, { kind: 'arc' }>, t: number, tag: string): CurveSegment2[] {
  const t0 = g.sweep >= 0 ? g.t0 : g.t0 + g.sweep, sweep = Math.abs(g.sweep), t1 = t0 + sweep, R = g.r + t, r = g.r - t;
  const outer: CurveSegment2 = { kind: 'arc', c: g.c, r: R, t0, sweep, tag };
  if (r > 1e-12 * R) return [outer, { kind: 'line', a: at(g.c, R, t1), b: at(g.c, r, t1), tag }, { kind: 'arc', c: g.c, r, t0: t1, sweep: -sweep, tag }, { kind: 'line', a: at(g.c, r, t0), b: at(g.c, R, t0), tag }];
  return [outer, { kind: 'line', a: at(g.c, R, t1), b: g.c, tag }, { kind: 'line', a: g.c, b: at(g.c, R, t0), tag }];
}
const endOf = (g: CurveSegment2): XY => g.kind === 'line' ? g.b : g.kind === 'arc' ? at(g.c, g.r, g.t0 + g.sweep) : g.f(g.t1);
const startOf = (g: CurveSegment2): XY => g.kind === 'line' ? g.a : g.kind === 'arc' ? at(g.c, g.r, g.t0) : g.f(g.t0);
const ringsOf = (regions: readonly CurveRegion2[]) => regions.flatMap(r => [r.outer, ...r.holes]);

function subdivideCurveSpan(
  f: (u: number) => XY,
  a: number,
  pa: XY,
  b: number,
  pb: XY,
  depth: number,
  maxDepth: number,
  chordTol: number,
  pts: XY[],
): void {
  const mid = 0.5 * (a + b);
  const pm = f(mid);
  if (depth < maxDepth) {
    const dx = pb[0] - pa[0], dy = pb[1] - pa[1], l = Math.hypot(dx, dy);
    const dev = l > 1e-12
      ? Math.abs((pm[0] - pa[0]) * dy - (pm[1] - pa[1]) * dx) / l
      : Math.hypot(pm[0] - pa[0], pm[1] - pa[1]);
    if (dev > chordTol) {
      subdivideCurveSpan(f, a, pa, mid, pm, depth + 1, maxDepth, chordTol, pts);
      subdivideCurveSpan(f, mid, pm, b, pb, depth + 1, maxDepth, chordTol, pts);
      return;
    }
  }
  pts.push(pb);
}

/**
 * Adaptively tessellate a parametric 2D `curve` segment into a closed-endpoint polyline of straight `line` segments
 * within `chordTol` deviation so `erodeSection` and `growSection` handle splines, ellipses, and equation curves.
 */
function approximateCurveSegment(
  g: Extract<CurveSegment2, { kind: 'curve' }>,
  chordTol: number,
): LineOrArc[] {
  const minSub = 8;
  const maxDepth = 3; // up to 8 * 2^3 = 64 segments per curve span
  const pts: XY[] = [g.f(g.t0)];
  for (let i = 0; i < minSub; i++) {
    const a = g.t0 + (g.t1 - g.t0) * (i / minSub);
    const b = g.t0 + (g.t1 - g.t0) * ((i + 1) / minSub);
    subdivideCurveSpan(g.f, a, pts[pts.length - 1], b, g.f(b), 0, maxDepth, chordTol, pts);
  }
  const out: LineOrArc[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-9) {
      out.push({ kind: 'line', a, b, tag: g.tag });
    }
  }
  return out;
}

function normalizeRingToLineArc(ring: readonly CurveSegment2[], chordTol: number): CurveSegment2[] {
  const out: CurveSegment2[] = [];
  for (const g of ring) {
    if (g.kind === 'curve') out.push(...approximateCurveSegment(g, chordTol));
    else out.push(g);
  }
  return out;
}

/** Normalize any `kind: 'curve'` segments into chord-bounded `line` segments; zero-copy when already line/arc only. */
function normalizeRegionsToLineArc(regions: readonly CurveRegion2[], tol: number): readonly CurveRegion2[] {
  let hasCurve = false;
  outerCheck: for (const r of regions) {
    for (const g of r.outer) if (g.kind === 'curve') { hasCurve = true; break outerCheck; }
    for (const h of r.holes) for (const g of h) if (g.kind === 'curve') { hasCurve = true; break outerCheck; }
  }
  if (!hasCurve) return regions;
  const chordTol = Math.max(tol * 2, 0.02);
  return regions.map(r => ({
    outer: normalizeRingToLineArc(r.outer, chordTol),
    holes: r.holes.map(h => normalizeRingToLineArc(h, chordTol)),
  }));
}

/** Build the outward growth ring(s) past an opened arc wall so erosion cuts cleanly through the curved opening. */
function openArcGrowthRings(g: Extract<CurveSegment2, { kind: 'arc' }>, t: number): CurveSegment2[][] {
  const pad = 2 * t + 1;
  const tag = g.tag;
  if (Math.abs(g.sweep) >= TAU - 1e-12) {
    if (g.sweep < 0) return [circle(g.c, g.r, tag ?? '')];
    return [circle(g.c, g.r + pad, tag ?? '')];
  }
  if (g.sweep > 0) {
    const R = g.r + pad;
    const t0 = g.t0, t1 = g.t0 + g.sweep;
    return [[
      { kind: 'arc', c: g.c, r: R, t0, sweep: g.sweep, tag },
      { kind: 'line', a: at(g.c, R, t1), b: at(g.c, g.r, t1), tag },
      { kind: 'arc', c: g.c, r: g.r, t0: t1, sweep: -g.sweep, tag },
      { kind: 'line', a: at(g.c, g.r, t0), b: at(g.c, R, t0), tag },
    ]];
  }
  const sweepAbs = -g.sweep;
  const t0 = g.t0, t1 = g.t0 + g.sweep;
  const rIn = g.r - pad;
  if (rIn > 1e-6 * g.r) {
    return [[
      { kind: 'arc', c: g.c, r: g.r, t0: t1, sweep: sweepAbs, tag },
      { kind: 'line', a: at(g.c, g.r, t0), b: at(g.c, rIn, t0), tag },
      { kind: 'arc', c: g.c, r: rIn, t0, sweep: -sweepAbs, tag },
      { kind: 'line', a: at(g.c, rIn, t1), b: at(g.c, g.r, t1), tag },
    ]];
  }
  return [[
    { kind: 'arc', c: g.c, r: g.r, t0: t1, sweep: sweepAbs, tag },
    { kind: 'line', a: at(g.c, g.r, t0), b: g.c, tag },
    { kind: 'line', a: g.c, b: at(g.c, g.r, t1), tag },
  ]];
}

/**
 * The section's regions eroded by `t`. `open(tag)` names the segments whose wall is removed (straight, or curved
 * when `allowOpenArc` is true); `wallTag(tag)` tags the new wall facing a segment.
 */
export function erodeSection(
  regions: readonly CurveRegion2[],
  t: number,
  open: (tag: string | undefined) => boolean,
  wallTag: (tag: string | undefined) => string,
  tol: number,
  allowOpenArc = true,
): CurveRegion2[] {
  const norm = normalizeRegionsToLineArc(regions, tol);
  const fast = tryDirectSmoothErode(norm, t, open, wallTag, tol);
  if (fast) return fast;
  // Each swept segment is a region given by its rings (an annulus has two).
  const swept: CurveSegment2[][][] = [], grown: CurveSegment2[][] = [];
  for (const ring of ringsOf(norm)) {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const g = ring[i];
      const tag = wallTag(g.tag);
      if (open(g.tag)) {
        // Material lies left of every segment: grow the section rightwards past the open wall.
        if (g.kind === 'line') {
          const d: XY = [g.b[0] - g.a[0], g.b[1] - g.a[1]], l = len2(d), m: XY = [d[1] / l * (2 * t + 1), -d[0] / l * (2 * t + 1)];
          grown.push([{ kind: 'line', a: g.b, b: g.a, tag: g.tag }, { kind: 'line', a: g.a, b: [g.a[0] + m[0], g.a[1] + m[1]], tag: g.tag }, { kind: 'line', a: [g.a[0] + m[0], g.a[1] + m[1]], b: [g.b[0] + m[0], g.b[1] + m[1]], tag: g.tag }, { kind: 'line', a: [g.b[0] + m[0], g.b[1] + m[1]], b: g.b, tag: g.tag }]);
        } else if (allowOpenArc && g.kind === 'arc') {
          const arcRings = openArcGrowthRings(g, t);
          for (let ri = 0; ri < arcRings.length; ri++) grown.push(arcRings[ri]);
        } else {
          throw new Error(allowOpenArc
            ? `only straight or arc walls can be left open (${g.tag ?? 'a curved wall'})`
            : `only straight walls can be left open (${g.tag ?? 'a curved wall'})`);
        }
        continue;
      }
      if (g.kind === 'line') swept.push([capsule(g.a, g.b, t, tag)]);
      else if (g.kind === 'arc') {
        if (Math.abs(g.sweep) >= TAU - 1e-12) {
          // A whole circle: the annulus r ± t (a disc when r ≤ t).
          swept.push(g.r - t > 1e-12 * g.r ? [circle(g.c, g.r + t, tag), [{ kind: 'arc', c: g.c, r: g.r - t, t0: 0, sweep: -TAU, tag }]] : [circle(g.c, g.r + t, tag)]);
        } else {
          swept.push([band(g, t, tag)]);
          const prev = ring[(i - 1 + n) % n];
          const next = ring[(i + 1) % n];
          // Emit start disc unless the previous closed segment already meets smoothly (or already emitted its end disc).
          const smoothStart = n > 1 && !open(prev.tag) && smoothJoint(prev, g);
          const prevEmittedDisc = n > 1 && !open(prev.tag) && prev.kind === 'line';
          if (!smoothStart && !prevEmittedDisc) swept.push([circle(startOf(g), t, tag)]);
          // Emit end disc unless the next closed segment meets smoothly (or is a line whose capsule already covers this vertex).
          const smoothEnd = n > 1 && !open(next.tag) && smoothJoint(g, next);
          const nextIsClosedLine = n > 1 && !open(next.tag) && next.kind === 'line';
          if (!smoothEnd && !nextIsClosedLine) swept.push([circle(endOf(g), t, tag)]);
        }
      } else throw new Error('only line and arc sections can be offset');
    }
  }
  let base: readonly CurveRegion2[] = norm;
  for (const g of grown) base = booleanCurveRegions(ringsOf(base), [g], 'union', tol);
  // Balanced binary-tree union of the swept segments (avoids O(N^3) linear accumulation on dense biarc profiles).
  const reach: CurveRegion2[] = unionRegionsBalanced(swept, tol);
  return booleanCurveRegions(ringsOf(base), ringsOf(reach), 'difference', tol);
}

/** The section's regions grown by `t` (every point within t of them): the section and its boundary swept by a disc. */
export function growSection(regions: readonly CurveRegion2[], t: number, tol: number): CurveRegion2[] {
  const norm = normalizeRegionsToLineArc(regions, tol);
  const rings = ringsOf(norm);
  const totalSegs = rings.reduce((acc, r) => acc + r.length, 0);
  if (totalSegs <= 16) {
    let out: CurveRegion2[] = booleanCurveRegions(rings, [], 'union', tol);
    for (const ring of rings) for (const g of ring) {
      let shape: CurveSegment2[][];
      if (g.kind === 'line') shape = [capsule(g.a, g.b, t, g.tag ?? '')];
      else if (g.kind === 'arc') {
        if (Math.abs(g.sweep) >= TAU - 1e-12) shape = g.r - t > 1e-12 * g.r ? [circle(g.c, g.r + t, ''), [{ kind: 'arc', c: g.c, r: g.r - t, t0: 0, sweep: -TAU }]] : [circle(g.c, g.r + t, '')];
        else { out = booleanCurveRegions(ringsOf(out), [circle(startOf(g), t, '')], 'union', tol); out = booleanCurveRegions(ringsOf(out), [circle(endOf(g), t, '')], 'union', tol); shape = [band(g, t, '')]; }
      } else throw new Error('only line and arc sections can be grown');
      out = booleanCurveRegions(ringsOf(out), ringsOf(booleanCurveRegions(shape, [], 'union', tol)), 'union', tol);
    }
    return out;
  }
  const shapes: (readonly (readonly CurveSegment2[])[])[] = [rings];
  for (const ring of rings) {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const g = ring[i];
      if (g.kind === 'line') shapes.push([capsule(g.a, g.b, t, g.tag ?? '')]);
      else if (g.kind === 'arc') {
        if (Math.abs(g.sweep) >= TAU - 1e-12) {
          shapes.push(g.r - t > 1e-12 * g.r ? [circle(g.c, g.r + t, ''), [{ kind: 'arc', c: g.c, r: g.r - t, t0: 0, sweep: -TAU }]] : [circle(g.c, g.r + t, '')]);
        } else {
          shapes.push([band(g, t, '')]);
          const prev = ring[(i - 1 + n) % n];
          const next = ring[(i + 1) % n];
          if (!(n > 1 && (smoothJoint(prev, g) || prev.kind === 'line'))) shapes.push([circle(startOf(g), t, '')]);
          if (!(n > 1 && (smoothJoint(g, next) || next.kind === 'line'))) shapes.push([circle(endOf(g), t, '')]);
        }
      } else throw new Error('only line and arc sections can be grown');
    }
  }
  return unionRegionsBalanced(shapes, tol);
}

