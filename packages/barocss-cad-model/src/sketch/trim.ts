// Trimming a sketch, as sketchers do to make one outline of overlapping shapes: a click on a piece of a
// line, arc or circle removes it back to where it crosses another (or the whole piece, crossing nothing);
// the shape left open is an outline with ends, and open outlines meeting end to end join — when they
// close up, into one closed outline. A rectangle and a circle across its edge become a keyhole after two
// trims: the rectangle's edge inside the circle, then the circle's arc inside the rectangle.
import { ExtrudedProfileLimits } from '@barocss/cad';
import type { SketchShape } from './types';
import { arcOf } from './profile';
import { bezierPoint, splitCubicBezier, subCubicBezier, wellFormedBezierSegment } from './bezier';
import { carryPolygon, inheritIds, nextIdOf, withIds } from './entityIds';
import type { XY as P2 } from '../doc/drawingTypes';

type BezSeg = { readonly cp1: P2; readonly cp2: P2 };
type Poly = { points: P2[]; bulges: number[]; beziers?: (BezSeg | null)[]; closed: boolean };
/** A piece of an outline on t ∈ [0, 1]: a line a→b, an arc about c from angle t0 by sw (a full circle: sw = 2π), or a cubic Bézier. */
type Piece =
  | { kind: 'line'; a: P2; b: P2 }
  | { kind: 'arc'; c: P2; r: number; t0: number; sw: number }
  | { kind: 'bezier'; a: P2; cp1: P2; cp2: P2; b: P2 };

const TAU = 2 * Math.PI, r6 = (v: number) => Math.round(v * 1e6) / 1e6;
const cloneBez = (bz: unknown): BezSeg | null =>
  wellFormedBezierSegment(bz) ? { cp1: [bz.cp1[0], bz.cp1[1]], cp2: [bz.cp2[0], bz.cp2[1]] } : null;
const at = (s: Piece, t: number): P2 =>
  s.kind === 'line'
    ? [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t]
    : s.kind === 'arc'
      ? [s.c[0] + s.r * Math.cos(s.t0 + s.sw * t), s.c[1] + s.r * Math.sin(s.t0 + s.sw * t)]
      : bezierPoint([s.a, s.cp1, s.cp2, s.b], t);

/** A shape as an outline of points, bulges, and optional cubic Bézier segments (a circle: null, it has no points). */
function polyOf(s: SketchShape): Poly | null {
  switch (s.kind) {
    case 'rectangle': return { points: [s.a, [s.b[0], s.a[1]], s.b, [s.a[0], s.b[1]]], bulges: [0, 0, 0, 0], closed: true };
    case 'circle': return null;
    case 'slot': {
      const l = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) || 1, n: P2 = [-(s.b[1] - s.a[1]) / l * s.r, (s.b[0] - s.a[0]) / l * s.r];
      return { points: [[s.a[0] - n[0], s.a[1] - n[1]], [s.b[0] - n[0], s.b[1] - n[1]], [s.b[0] + n[0], s.b[1] + n[1]], [s.a[0] + n[0], s.a[1] + n[1]]], bulges: [0, 1, 0, 1], closed: true };
    }
    case 'polygon': {
      const hasBeziers = !!s.beziers?.some(wellFormedBezierSegment);
      const beziers = hasBeziers ? s.points.map((_, i) => cloneBez(s.beziers?.[i])) : undefined;
      return { points: s.points, bulges: s.points.map((_, i) => s.bulges?.[i] ?? 0), ...(beziers ? { beziers } : {}), closed: s.closed };
    }
    case 'bezier': case 'equation-curve': case 'text': return null;
  }
}
function piecesOf(s: SketchShape): Piece[] {
  if (s.kind === 'circle') return [{ kind: 'arc', c: s.c, r: s.r, t0: 0, sw: TAU }];
  // (A Bézier curve, equation curve, or unexploded text entity has no pieces: not trimmed, split or extended, and no cutting edge.)
  if (s.kind === 'bezier' || s.kind === 'equation-curve' || s.kind === 'text') return [];
  const p = polyOf(s)!, n = p.points.length, out: Piece[] = [];
  for (let i = 0; i < (p.closed ? n : n - 1); i++) {
    const a = p.points[i], b = p.points[(i + 1) % n];
    const bz = p.beziers?.[i];
    if (bz) { out.push({ kind: 'bezier', a, cp1: bz.cp1, cp2: bz.cp2, b }); continue; }
    if (!p.bulges[i]) { out.push({ kind: 'line', a, b }); continue; }
    const arc = arcOf(a, b, p.bulges[i]); out.push({ kind: 'arc', c: arc.center, r: arc.radius, t0: arc.start, sw: arc.sweep });
  }
  return out;
}

/** The parameter of a point on a piece (its nearest for a line/bezier; by angle for an arc, in [0, 1) for a circle). */
function paramOf(s: Piece, p: P2): number {
  if (s.kind === 'line') { const d = [s.b[0] - s.a[0], s.b[1] - s.a[1]], l2 = d[0] * d[0] + d[1] * d[1] || 1; return ((p[0] - s.a[0]) * d[0] + (p[1] - s.a[1]) * d[1]) / l2; }
  if (s.kind === 'bezier') {
    const N = 32;
    let bestT = 0, bestD2 = Infinity;
    for (let k = 0; k <= N; k++) {
      const t = k / N, q = at(s, t);
      const d2 = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
      if (d2 < bestD2) { bestD2 = d2; bestT = t; }
    }
    let lo = Math.max(0, bestT - 1 / N), hi = Math.min(1, bestT + 1 / N);
    for (let iter = 0; iter < 28; iter++) {
      const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
      const q1 = at(s, m1), q2 = at(s, m2);
      const d1 = (q1[0] - p[0]) ** 2 + (q1[1] - p[1]) ** 2;
      const d2 = (q2[0] - p[0]) ** 2 + (q2[1] - p[1]) ** 2;
      if (d1 < d2) hi = m2; else lo = m1;
    }
    return 0.5 * (lo + hi);
  }
  const g = (Math.atan2(p[1] - s.c[1], p[0] - s.c[0]) - s.t0) * Math.sign(s.sw), u = ((g % TAU) + TAU) % TAU / Math.abs(s.sw);
  // Past the end of an arc: the nearer reading (just before the start, or just after the end).
  return u > 1 && Math.abs(s.sw) < TAU ? (u - 1 < TAU / Math.abs(s.sw) - u ? u : u - TAU / Math.abs(s.sw)) : u;
}
function distance(s: Piece, p: P2): number {
  const t = Math.max(0, Math.min(1, paramOf(s, p))), q = at(s, t);
  return Math.hypot(q[0] - p[0], q[1] - p[1]);
}
function bezierCrossingsWithFn(bz: Extract<Piece, { kind: 'bezier' }>, fn: (p: P2) => number): number[] {
  const N = 48, roots: number[] = [];
  let tPrev = 0, vPrev = fn(at(bz, 0));
  for (let k = 1; k <= N; k++) {
    const tCur = k / N, vCur = fn(at(bz, tCur));
    if (Math.abs(vCur) <= 1e-12) {
      roots.push(tCur);
    } else if (vPrev * vCur < 0) {
      let lo = tPrev, hi = tCur, vLo = vPrev;
      for (let iter = 0; iter < 48; iter++) {
        const mid = 0.5 * (lo + hi), vMid = fn(at(bz, mid));
        if (Math.abs(vMid) <= 1e-14) { lo = hi = mid; break; }
        if (vLo * vMid <= 0) hi = mid; else { lo = mid; vLo = vMid; }
      }
      roots.push(0.5 * (lo + hi));
    }
    tPrev = tCur; vPrev = vCur;
  }
  return roots;
}
/** Parameters on `s` where it meets `o` (both bounded). */
function crossings(s: Piece, o: Piece): number[] {
  const eps = 1e-9, pts: P2[] = [];
  const onBoth = (p: P2) => [s, o].every(x => { const t = paramOf(x, p); return t >= -eps && t <= 1 + eps; });
  if (s.kind === 'bezier' || o.kind === 'bezier') {
    const dedup = (ts: number[]) => {
      const sorted = ts.filter(t => t >= -1e-6 && t <= 1 + 1e-6).map(t => Math.max(0, Math.min(1, t))).sort((a, b) => a - b);
      const out: number[] = [];
      for (const t of sorted) if (!out.length || t - out[out.length - 1] > 1e-5) out.push(t);
      return out;
    };
    if (s.kind === 'bezier' && o.kind === 'line') {
      const dx = o.b[0] - o.a[0], dy = o.b[1] - o.a[1];
      const ts = bezierCrossingsWithFn(s, p => (p[0] - o.a[0]) * dy - (p[1] - o.a[1]) * dx);
      return dedup(ts.filter(t => { const u = paramOf(o, at(s, t)); return u >= -1e-6 && u <= 1 + 1e-6; }));
    }
    if (o.kind === 'bezier' && s.kind === 'line') {
      const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1];
      const to = bezierCrossingsWithFn(o, p => (p[0] - s.a[0]) * dy - (p[1] - s.a[1]) * dx);
      return dedup(to.map(u => paramOf(s, at(o, u))).filter(t => t >= -1e-6 && t <= 1 + 1e-6));
    }
    if (s.kind === 'bezier' && o.kind === 'arc') {
      const ts = bezierCrossingsWithFn(s, p => Math.hypot(p[0] - o.c[0], p[1] - o.c[1]) - o.r);
      return dedup(ts.filter(t => { const u = paramOf(o, at(s, t)); return u >= -1e-6 && u <= 1 + 1e-6; }));
    }
    if (o.kind === 'bezier' && s.kind === 'arc') {
      const to = bezierCrossingsWithFn(o, p => Math.hypot(p[0] - s.c[0], p[1] - s.c[1]) - s.r);
      return dedup(to.map(u => paramOf(s, at(o, u))).filter(t => t >= -1e-6 && t <= 1 + 1e-6));
    }
    // bezier x bezier: chord intersection + alternating projection refinement.
    const N = 48;
    const sPts = Array.from({ length: N + 1 }, (_, k) => at(s, k / N));
    const oPts = Array.from({ length: N + 1 }, (_, k) => at(o, k / N));
    const found: number[] = [];
    for (let i = 0; i < N; i++) {
      const a0 = sPts[i], a1 = sPts[i + 1];
      for (let j = 0; j < N; j++) {
        const b0 = oPts[j], b1 = oPts[j + 1];
        const d1x = a1[0] - a0[0], d1y = a1[1] - a0[1];
        const d2x = b1[0] - b0[0], d2y = b1[1] - b0[1];
        const den = d1x * d2y - d1y * d2x;
        if (Math.abs(den) <= 1e-12) continue;
        const u = ((b0[0] - a0[0]) * d2y - (b0[1] - a0[1]) * d2x) / den;
        const v = ((b0[0] - a0[0]) * d1y - (b0[1] - a0[1]) * d1x) / den;
        if (u < -1e-3 || u > 1 + 1e-3 || v < -1e-3 || v > 1 + 1e-3) continue;
        let ts = Math.max(0, Math.min(1, (i + u) / N));
        let to = Math.max(0, Math.min(1, (j + v) / N));
        for (let iter = 0; iter < 8; iter++) {
          to = Math.max(0, Math.min(1, paramOf(o, at(s, ts))));
          ts = Math.max(0, Math.min(1, paramOf(s, at(o, to))));
        }
        const ps = at(s, ts), po = at(o, to);
        if (Math.hypot(ps[0] - po[0], ps[1] - po[1]) <= 1e-4) found.push(ts);
      }
    }
    return dedup(found);
  }
  if (s.kind === 'line' && o.kind === 'line') {
    const d1 = [s.b[0] - s.a[0], s.b[1] - s.a[1]], d2 = [o.b[0] - o.a[0], o.b[1] - o.a[1]], den = d1[0] * d2[1] - d1[1] * d2[0];
    if (Math.abs(den) > 1e-12) { const t = ((o.a[0] - s.a[0]) * d2[1] - (o.a[1] - s.a[1]) * d2[0]) / den; pts.push(at(s, t)); }
  } else if (s.kind === 'arc' && o.kind === 'arc') {
    const dx = o.c[0] - s.c[0], dy = o.c[1] - s.c[1], D = Math.hypot(dx, dy);
    if (D > 1e-12) {
      const x = (s.r * s.r - o.r * o.r + D * D) / (2 * D), h2 = s.r * s.r - x * x;
      if (h2 >= -1e-9) { const h = Math.sqrt(Math.max(0, h2)), mx = s.c[0] + x * dx / D, my = s.c[1] + x * dy / D; pts.push([mx + h * dy / D, my - h * dx / D], [mx - h * dy / D, my + h * dx / D]); }
    }
  } else {
    const L = (s.kind === 'line' ? s : o) as Extract<Piece, { kind: 'line' }>, C = (s.kind === 'arc' ? s : o) as Extract<Piece, { kind: 'arc' }>;
    const d = [L.b[0] - L.a[0], L.b[1] - L.a[1]], l = Math.hypot(d[0], d[1]) || 1, u = [d[0] / l, d[1] / l], f = [L.a[0] - C.c[0], L.a[1] - C.c[1]];
    const B = f[0] * u[0] + f[1] * u[1], disc = B * B - (f[0] * f[0] + f[1] * f[1] - C.r * C.r);
    if (disc >= -1e-9) { const q = Math.sqrt(Math.max(0, disc)); for (const k of [-B - q, -B + q]) pts.push([L.a[0] + u[0] * k, L.a[1] + u[1] * k]); }
  }
  return pts.filter(onBoth).map(p => paramOf(s, p));
}

/** A newly inserted straight side may meet only its two neighbors, at their shared ends. */
export function sideMeetsOtherOutline(shape: Extract<SketchShape, { kind: 'polygon' }>, index: number): boolean {
  const pieces = piecesOf(shape), n = pieces.length, line = pieces[index];
  if (line?.kind !== 'line') return true;
  const before = (index - 1 + n) % n, after = (index + 1) % n;
  const meets = (other: Piece) => crossings(line, other).length > 0
    // The crossing calculation leaves parallel lines alone.
    || (other.kind === 'line' && [line.a, line.b].some(p => distance(other, p) <= 1e-6))
    || (other.kind === 'line' && [other.a, other.b].some(p => distance(line, p) <= 1e-6));
  return pieces.some((other, i) => i !== index && i !== before && i !== after && meets(other))
    || (shape.circles ?? []).some(c => meets({ kind: 'arc', c: c.c, r: c.r, t0: 0, sw: TAU }));
}

/** A new arc may touch only its two neighbors, where their ends are already shared. */
export function arcMeetsOtherOutline(shape: Extract<SketchShape, { kind: 'polygon' }>, index: number): boolean {
  const pieces = piecesOf(shape), n = pieces.length, arc = pieces[index];
  if (arc?.kind !== 'arc') return true;
  const before = (index - 1 + n) % n, after = (index + 1) % n;
  return pieces.some((other, i) => i !== index && i !== before && i !== after && arcMeetsPiece(arc, other))
    || (shape.circles ?? []).some(c => arcMeetsPiece(arc, { kind: 'arc', c: c.c, r: c.r, t0: 0, sw: TAU }));
}

function arcMeetsPiece(arc: ArcPiece, other: Piece): boolean {
  if (other.kind === 'bezier') return crossings(arc, other).length > 0;
  const tol = ExtrudedProfileLimits.tolerance;
  const onBoth = (p: P2) => distance(arc, p) <= tol && distance(other, p) <= tol;
  const ends = [0, 1];
  if (ends.some(t => distance(arc, at(other, t)) <= tol || distance(other, at(arc, t)) <= tol)) return true;

  if (other.kind === 'line') {
    const dx = other.b[0] - other.a[0], dy = other.b[1] - other.a[1], length = Math.hypot(dx, dy);
    if (!length) return false;
    const ux = dx / length, uy = dy / length;
    const x = arc.c[0] - other.a[0], y = arc.c[1] - other.a[1];
    const along = ux * x + uy * y, offset = ux * y - uy * x;
    const gap = arc.r - Math.abs(offset);
    if (gap < -tol) return false;
    // The factored half-chord avoids subtracting two squared distances to a distant line endpoint.
    const half = Math.sqrt(Math.max(0, gap) * (arc.r + Math.abs(offset)));
    return [-half, half].some(step => {
      const t = along + step;
      return t >= -tol && t <= length + tol && onBoth([arc.c[0] + uy * offset + ux * step, arc.c[1] - ux * offset + uy * step]);
    });
  }

  const dx = other.c[0] - arc.c[0], dy = other.c[1] - arc.c[1], separation = Math.hypot(dx, dy);
  const outer = arc.r + other.r, inner = Math.abs(arc.r - other.r);
  if (separation > outer + tol || separation < inner - tol) return false;
  if (separation <= tol) {
    // For coincident circles, overlapping finite intervals include an endpoint of at least one arc.
    const onProjectedArc = (a: ArcPiece, b: ArcPiece, t: number) => {
      const angle = a.t0 + t * a.sw;
      return distance(b, [b.c[0] + b.r * Math.cos(angle), b.c[1] + b.r * Math.sin(angle)]) <= 2 * tol;
    };
    return ends.some(t => onProjectedArc(arc, other, t) || onProjectedArc(other, arc, t));
  }

  const ux = dx / separation, uy = dy / separation;
  if (separation >= outer || separation <= inner) {
    const radial = separation <= inner && arc.r < other.r ? -arc.r : arc.r;
    return onBoth([arc.c[0] + ux * radial, arc.c[1] + uy * radial]);
  }
  const along = (separation + (arc.r - other.r) / separation * outer) / 2;
  const half = Math.sqrt((outer - separation) * (outer + separation)
    * (separation - inner) * (separation + inner)) / (2 * separation);
  return [-half, half].some(step => onBoth([arc.c[0] + ux * along - uy * step, arc.c[1] + uy * along + ux * step]));
}

/** The outline of piece `s` from t0 to t1 as its start point, bulge, and optional cubic Bézier handles. */
const partBulge = (s: Piece, t0: number, t1: number) => s.kind === 'arc' ? Math.round(Math.tan(s.sw * (t1 - t0) / 4) * 1e9) / 1e9 : 0;
const partBezier = (s: Piece, t0: number, t1: number): BezSeg | null => {
  if (s.kind !== 'bezier') return null;
  const sub = subCubicBezier(s.a, s.cp1, s.cp2, s.b, t0, t1);
  return { cp1: [r6(sub.cp1[0]), r6(sub.cp1[1])], cp2: [r6(sub.cp2[0]), r6(sub.cp2[1])] };
};
const pt = (s: Piece, t: number): P2 => { const q = at(s, t); return [r6(q[0]), r6(q[1])]; };

/** The piece nearest `p` (within `tol` mm) and the part of it a trim there removes: t from lo to hi. */
interface Target { shape: number; piece: number; s: Piece; full: boolean; lo: number; hi: number; gone: boolean }
function target(shapes: SketchShape[], p: P2, tol: number, protectedShapes?: ReadonlySet<SketchShape>, exact?: { shape: number; side: number }, excludedBoundaries?: ReadonlySet<SketchShape>): Target | null {
  let best: { shape: number; piece: number; d: number } | null = null;
  const pieces = shapes.map(piecesOf);
  pieces.forEach((ps, si) => {
    if (protectedShapes?.has(shapes[si])) return;
    ps.forEach((s, pi) => {
      if (exact && (exact.shape !== si || exact.side !== pi)) return;
      const d = distance(s, p);
      if (d <= tol && (!best || d < best.d)) best = { shape: si, piece: pi, d };
    });
  });
  if (!best) return null;
  const { shape: si, piece: pi } = best as { shape: number; piece: number }, s = pieces[si][pi];
  const full = s.kind === 'arc' && Math.abs(s.sw) >= TAU - 1e-12, tp = paramOf(s, p);
  const cuts = pieces.flatMap((ps, sj) => excludedBoundaries?.has(shapes[sj]) ? []
    : ps.flatMap((o, pj) => sj === si && pj === pi ? [] : crossings(s, o))).filter(t => full ? true : t > 1e-7 && t < 1 - 1e-7);
  if (exact && cuts.some(t => Math.abs(t - tp) <= 1e-7)) return null;
  if (full) {
    // A circle: crossing nothing (or once) it goes; else the arc between the crossings either side of the click.
    const ts = [...new Set(cuts.map(t => ((t % 1) + 1) % 1))].sort((a, b) => a - b);
    if (ts.length < 2) return { shape: si, piece: pi, s, full, lo: 0, hi: 1, gone: true };
    const hi = ts.find(t => t > tp) ?? ts[0] + 1, lo = [...ts].reverse().find(t => t < tp) ?? ts[ts.length - 1] - 1;
    return { shape: si, piece: pi, s, full, lo, hi, gone: false };
  }
  return { shape: si, piece: pi, s, full, lo: Math.max(0, ...cuts.filter(t => t < tp)), hi: Math.min(1, ...cuts.filter(t => t > tp)), gone: false };
}

/** The part a trim at `p` would remove, sampled (for the hover highlight), or null off the sketch. */
export function trimPreview(shapes: SketchShape[], p: P2, tol: number, protectedShapes?: ReadonlySet<SketchShape>,
  excludedBoundaries?: ReadonlySet<SketchShape>): P2[] | null {
  const t = target(shapes, p, tol, protectedShapes, undefined, excludedBoundaries); if (!t) return null;
  const n = t.s.kind === 'line' ? 1 : t.s.kind === 'bezier' ? 24 : Math.max(2, Math.ceil(Math.abs(t.s.sw) * (t.hi - t.lo) / (Math.PI / 24)));
  return Array.from({ length: n + 1 }, (_, k) => pt(t.s, t.lo + (t.hi - t.lo) * k / n));
}

/**
 * The sketch's shapes with the piece nearest `p` (within `tol` mm) trimmed back to its nearest crossings
 * on either side, and open outlines meeting end to end joined; or why not.
 */
export function trimAt(shapes: SketchShape[], p: P2, tol: number, protectedShapes?: ReadonlySet<SketchShape>,
  exact?: { shape: number; side: number }, excludedBoundaries?: ReadonlySet<SketchShape>): { shapes: SketchShape[] } | { error: string } {
  const T = target(shapes, p, tol, protectedShapes, exact, excludedBoundaries);
  if (!T) return { error: 'Click on a line, arc or circle of the sketch to trim it.' };
  const { shape: si, piece: pi, s, full, lo, hi } = T, shape = shapes[si];
  const rest = shapes.filter((_, k) => k !== si);
  // What the outline's attached circles become: shapes of their own.
  const loose: SketchShape[] = shape.kind === 'polygon' && shape.circles?.length ? shape.circles.map(c => ({ kind: 'circle', c: c.c, r: c.r, ...(shape.construction ? { construction: true as const } : {}) })) : [];
  const flag = shape.construction ? { construction: true as const } : {};
  const open = (points: P2[], bulges: number[], beziers?: (BezSeg | null)[]): SketchShape => ({
    kind: 'polygon', points, bulges, ...(beziers?.some(Boolean) ? { beziers } : {}), closed: false, ...flag,
  });
  let made: SketchShape[];
  if (full) made = T.gone ? [] : [open([pt(s, hi), pt(s, lo + 1)], [partBulge(s, hi, lo + 1), 0])];
  else {
    const P = polyOf(shape)!, n = P.points.length;
    if (P.closed) {
      // Round from the far end of the cut to its near end: the trimmed piece's rest, then all the others.
      const pts: P2[] = [], bs: number[] = [], bzs: (BezSeg | null)[] = [];
      if (hi < 1) { pts.push(pt(s, hi)); bs.push(partBulge(s, hi, 1)); bzs.push(partBezier(s, hi, 1)); }
      for (let k = 1; k < n; k++) { const i = (pi + k) % n; pts.push(P.points[i]); bs.push(P.bulges[i]); bzs.push(cloneBez(P.beziers?.[i])); }
      pts.push(P.points[pi]); bs.push(lo > 0 ? partBulge(s, 0, lo) : 0); bzs.push(lo > 0 ? partBezier(s, 0, lo) : null);
      if (lo > 0) { pts.push(pt(s, lo)); bs.push(0); bzs.push(null); }
      made = [open(pts, bs, bzs)];
    } else {
      made = [];
      const head: P2[] = P.points.slice(0, pi + 1), hb = P.bulges.slice(0, pi);
      const hbz: (BezSeg | null)[] = Array.from({ length: pi }, (_, k) => cloneBez(P.beziers?.[k]));
      if (lo > 0) { hb.push(partBulge(s, 0, lo)); hbz.push(partBezier(s, 0, lo)); head.push(pt(s, lo)); }
      if (head.length >= 2) made.push(open(head, [...hb, 0], [...hbz, null]));
      const tail: P2[] = [], tb: number[] = [], tbz: (BezSeg | null)[] = [];
      if (hi < 1) { tail.push(pt(s, hi)); tb.push(partBulge(s, hi, 1)); tbz.push(partBezier(s, hi, 1)); }
      for (let i = pi + 1; i < n; i++) { tail.push(P.points[i]); tb.push(i < n - 1 ? P.bulges[i] : 0); tbz.push(i < n - 1 ? cloneBez(P.beziers?.[i]) : null); }
      if (tail.length >= 2) made.push(open(tail, tb, tbz));
    }
  }
  // (The pieces left keep their sides' ids by where they start, R10a.)
  const joined = joinOpen([...rest.slice(0, si), ...made, ...rest.slice(si), ...loose], undefined, protectedShapes);
  return { shapes: inheritIds(shapes, joined, protectedShapes) };
}

/** Open outlines (of one kind, drawn or construction) meeting end to end joined; closed up when they meet themselves. */
export function joinOpen(shapes: SketchShape[], tol = 1e-4, protectedShapes?: ReadonlySet<SketchShape>): SketchShape[] {
  const same = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= tol;
  type Open = Extract<SketchShape, { kind: 'polygon' }>;
  const isOpen = (s: SketchShape): s is Open => !protectedShapes?.has(s) && s.kind === 'polygon' && !s.closed && !s.pending && s.points.length >= 2;
  const hasBeziers = (s: Open): boolean => Boolean(s.beziers?.some(Boolean));
  const revBezier = (bz: NonNullable<Open['beziers']>[number] | undefined) =>
    bz ? { cp1: [bz.cp2[0], bz.cp2[1]] as [number, number], cp2: [bz.cp1[0], bz.cp1[1]] as [number, number] } : null;
  const reversed = (s: Open): Open => {
    const n = s.points.length, b = s.bulges ?? s.points.map(() => 0);
    const beziers = hasBeziers(s)
      ? [...Array.from({ length: n - 1 }, (_, k) => revBezier(s.beziers?.[n - 2 - k])), null]
      : undefined;
    return {
      ...s,
      points: [...s.points].reverse(),
      bulges: [...Array.from({ length: n - 1 }, (_, k) => -(b[n - 2 - k] ?? 0)), 0],
      ...(beziers ? { beziers } : {}),
    };
  };
  const out = [...shapes];
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 0; i < out.length && !changed; i++) {
      const a = out[i]; if (!isOpen(a)) continue;
      // Meeting itself: closed.
      if (a.points.length >= 3 && same(a.points[0], a.points[a.points.length - 1])) {
        const n = a.points.length - 1, b = a.bulges ?? a.points.map(() => 0);
        const beziers = hasBeziers(a) ? Array.from({ length: n }, (_, k) => a.beziers?.[k] ?? null) : undefined;
        out[i] = {
          kind: 'polygon',
          points: a.points.slice(0, n),
          bulges: b.slice(0, n),
          ...(beziers ? { beziers } : {}),
          closed: true,
          ...(a.construction ? { construction: true as const } : {}),
        };
        changed = true; break;
      }
      for (let j = 0; j < out.length && !changed; j++) {
        const c = out[j]; if (j === i || !isOpen(c) || !!c.construction !== !!a.construction) continue;
        const end = a.points[a.points.length - 1];
        const next = same(end, c.points[0]) ? c : same(end, c.points[c.points.length - 1]) ? reversed(c) : null;
        if (!next) continue;
        const ab = Array.from({ length: a.points.length - 1 }, (_, k) => a.bulges?.[k] ?? 0);
        const nb = next.bulges ?? next.points.map(() => 0);
        const beziers = (hasBeziers(a) || hasBeziers(next))
          ? [
              ...Array.from({ length: a.points.length - 1 }, (_, k) => a.beziers?.[k] ?? null),
              ...Array.from({ length: next.points.length - 1 }, (_, k) => next.beziers?.[k] ?? null),
              null,
            ]
          : undefined;
        out[i] = {
          ...a,
          points: [...a.points, ...next.points.slice(1)],
          bulges: [...ab, ...nb],
          ...(beziers ? { beziers } : {}),
        };
        out.splice(j, 1); changed = true;
      }
    }
  }
  return out;
}

/**
 * Extending: the open end of a line or arc nearest `p` (an end piece of an open outline, within `tol`)
 * run on — a line straight on, an arc round its circle — to the first piece of the sketch it meets.
 */
type LinePiece = Extract<Piece, { kind: 'line' }>;
type ArcPiece = Extract<Piece, { kind: 'arc' }>;
type Reach = { shape: number; atEnd: boolean; end: P2 } & (
  { kind: 'line'; from: P2 } | { kind: 'arc'; s: ArcPiece; ext: ArcPiece; t: number }
);

const noForwardCrossing = 'Nothing lies ahead of that end to extend it to.';
const unresolvedCrossing = 'The first crossing cannot be resolved at sketch precision.';

/** The rounding remainder of a finite coordinate subtraction. */
function differenceRemainder(a: number, b: number, difference: number): number {
  const recoveredB = a - difference;
  return (a - (difference + recoveredB)) + (recoveredB - b);
}

/** Find the first isolated crossing on the ray beyond a line end. Distances are in sketch mm. */
function lineReach(pieces: Piece[][], shape: number, atEnd: boolean, s: LinePiece): Reach | { error: string } {
  const from = atEnd ? s.b : s.a, other = atEnd ? s.a : s.b;
  const dx = from[0] - other[0], dy = from[1] - other[1], length = Math.hypot(dx, dy);
  if (length === 0) return { error: noForwardCrossing };
  if (!Number.isFinite(length)) return { error: unresolvedCrossing };
  const ux = dx / length, uy = dy / length;
  const axisAligned = dx === 0 || dy === 0;
  const project = (x: number, y: number) => ux * x + uy * y;
  const side = (x: number, y: number) => ux * y - uy * x;
  // Estimate cancellation using only the terms of the current calculation.
  const roundoff = 8 * Number.EPSILON;
  const endpointBudget = 1e-6;
  let first = Infinity, firstError = 0, uncertain = Infinity;
  const defer = (earliest: number) => { uncertain = Math.min(uncertain, Math.max(0, earliest)); };
  const consider = (distance: number, error: number) => {
    if (!Number.isFinite(distance) || !Number.isFinite(error)) { defer(0); return; }
    if (distance + error <= 0) return;
    if (distance <= error || error > endpointBudget) defer(distance - error);
    else if (distance < first || (distance === first && error < firstError)) { first = distance; firstError = error; }
  };

  pieces.forEach((ps, si) => ps.forEach((target, pi) => {
    if (si === shape && pi === (atEnd ? ps.length - 1 : 0)) return;
    if (target.kind === 'line') {
      const ax = target.a[0] - from[0], ay = target.a[1] - from[1];
      const bx = target.b[0] - from[0], by = target.b[1] - from[1];
      const a = project(ax, ay), b = project(bx, by);
      // Use the source vector for the sign test to retain collinearity without unit-vector rounding.
      const rawA = dx * ay - dy * ax, rawB = dx * by - dy * bx;
      const ya = Number.isFinite(rawA) ? rawA / length : side(ax, ay);
      const yb = Number.isFinite(rawB) ? rawB / length : side(bx, by);
      if (![a, b, ya, yb].every(Number.isFinite) || Math.sign(ya) === Math.sign(yb)) return;
      if (ya === 0) { if (ax !== 0 || ay !== 0) consider(a, roundoff * (Math.abs(ux * ax) + Math.abs(uy * ay))); return; }
      if (yb === 0) { if (bx !== 0 || by !== 0) consider(b, roundoff * (Math.abs(ux * bx) + Math.abs(uy * by))); return; }
      // Accept an exact origin contact when both endpoints share its coordinate,
      // or when the local determinant uses only exact integer operations.
      if ((target.a[0] === from[0] && target.b[0] === from[0]) || (target.a[1] === from[1] && target.b[1] === from[1])) return;
      const ab = ax * by, ba = ay * bx;
      if (ab === ba && [...from, ...target.a, ...target.b, ax, ay, bx, by, ab, ba].every(Number.isSafeInteger)) return;
      const scale = Math.max(Math.abs(ya), Math.abs(yb)), wa = Math.abs(yb) / scale, wb = Math.abs(ya) / scale;
      const left = a * wa / (wa + wb), right = b * wb / (wa + wb);
      consider(left + right, roundoff * (Math.abs(left) + Math.abs(right)));
      return;
    }

    if (target.kind === 'bezier') {
      const ts = bezierCrossingsWithFn(target, p => (p[0] - from[0]) * uy - (p[1] - from[1]) * ux);
      for (const t of ts) {
        const q = at(target, t);
        const d = project(q[0] - from[0], q[1] - from[1]);
        if (d > 1e-6) consider(d, endpointBudget * 0.5);
      }
      return;
    }

    const x = target.c[0] - from[0], y = target.c[1] - from[1];
    const along = project(x, y), across = side(x, y), radius = target.r, sweep = Math.abs(target.sw);
    if (![along, across, radius, target.t0, sweep].every(Number.isFinite) || radius <= 0 || sweep === 0) return;
    const gap = radius - Math.abs(across);
    const xError = Math.abs(differenceRemainder(target.c[0], from[0], x));
    const yError = Math.abs(differenceRemainder(target.c[1], from[1], y));
    const alongError = Math.abs(ux) * xError + Math.abs(uy) * yError + roundoff * (Math.abs(ux * x) + Math.abs(uy * y));
    const sideError = Math.abs(uy) * xError + Math.abs(ux) * yError + (axisAligned ? 0 : roundoff * (Math.abs(ux * y) + Math.abs(uy * x)));
    const span = radius + Math.abs(across);
    const onArc = (offset: number, angleError = 0) => {
      const angle = Math.atan2(uy * offset - ux * across, ux * offset + uy * across);
      const signed = (angle - target.t0) * Math.sign(target.sw);
      const turn = ((signed % TAU) + TAU) % TAU;
      const slack = roundoff * TAU + angleError;
      return sweep >= TAU || turn <= sweep + slack || TAU - turn <= slack;
    };
    if (sideError > 0 && Math.abs(gap) <= sideError) {
      const possibleChord = Math.sqrt(Math.max(0, gap + sideError)) * Math.sqrt(span + sideError);
      if (along + alongError + possibleChord > 0 && onArc(0, Math.atan2(possibleChord, Math.abs(across)))) defer(along - alongError - possibleChord);
      return;
    }
    if (gap < 0) return;
    const halfChord = Math.sqrt(gap) * Math.sqrt(span);
    const chordError = gap === 0 ? 0 : span * sideError / halfChord;
    for (const offset of halfChord === 0 ? [0] : [-halfChord, halfChord]) {
      // Compute the angle around the center before translating the hit back to world coordinates.
      if (!onArc(offset)) continue;
      let distance = along + offset;
      const error = alongError + roundoff * Math.abs(offset) + chordError;
      if (Math.abs(distance) <= error && along * offset < 0) {
        // Recover the small root from the product of the roots when the direct sum cancels.
        const major = Math.max(Math.abs(x), Math.abs(y)), minor = Math.min(Math.abs(x), Math.abs(y));
        if (minor === 0 && major === radius && xError === 0 && yError === 0) continue;
        const centerSquared = x * x + y * y, radiusSquared = radius * radius;
        if (centerSquared === radiusSquared && [...from, ...target.c, x, y, radius, centerSquared].every(Number.isSafeInteger)) continue;
        const far = along - offset;
        distance = (major - radius) * ((major + radius) / far) + minor * (minor / far);
      }
      consider(distance, error);
    }
  }));

  if (uncertain < Infinity && uncertain <= first + firstError) return { error: unresolvedCrossing };
  if (!Number.isFinite(first)) return { error: noForwardCrossing };
  const offsetX = ux * first, offsetY = uy * first;
  const end: P2 = [r6(from[0] + offsetX), r6(from[1] + offsetY)];
  const movedX = end[0] - from[0], movedY = end[1] - from[1];
  if (!(project(movedX, movedY) > 0) || !(Math.hypot(movedX - offsetX, movedY - offsetY) + firstError <= endpointBudget)) return { error: unresolvedCrossing };
  return { kind: 'line', shape, atEnd, from, end };
}

function reach(shapes: SketchShape[], p: P2, tol: number, protectedShapes?: ReadonlySet<SketchShape>): Reach | { error: string } {
  const pieces = shapes.map(piecesOf);
  let best: { shape: number; atEnd: boolean; d: number } | null = null;
  shapes.forEach((sh, si) => {
    if (protectedShapes?.has(sh) || sh.kind !== 'polygon' || sh.closed || sh.points.length < 2) return;
    const ps = pieces[si];
    for (const [atEnd, piece] of [[false, ps[0]], [true, ps[ps.length - 1]]] as const) {
      const d = distance(piece, p); if (!Number.isFinite(d) || d > tol) continue;
      // (A one-piece line: the end nearer the click.)
      const t = paramOf(piece, p), end = ps.length === 1 ? t > 0.5 : atEnd;
      if (ps.length === 1 && end !== atEnd) continue;
      if (!best || d < best.d) best = { shape: si, atEnd: end, d };
    }
  });
  if (!best) return { error: 'Click near the open end of a line or arc to extend it.' };
  const { shape: si, atEnd } = best as { shape: number; atEnd: boolean }, ps = pieces[si], s = atEnd ? ps[ps.length - 1] : ps[0];
  if (s.kind === 'bezier') return { error: 'Cannot extend a cubic Bézier segment.' };
  if (s.kind === 'line') return lineReach(pieces, si, atEnd, s);
  // The run past the end, as a piece of its own from the end outwards.
  const rest = TAU - Math.abs(s.sw) - 1e-6, sg = Math.sign(s.sw);
  const ext: ArcPiece = atEnd ? { kind: 'arc', c: s.c, r: s.r, t0: s.t0 + s.sw, sw: sg * rest } : { kind: 'arc', c: s.c, r: s.r, t0: s.t0, sw: -sg * rest };
  const ts = pieces.flatMap((qs, sj) => qs.flatMap((o, pj) => {
    // (Not the piece being extended, nor — for its own outline — the piece it leaves from.)
    if (sj === si && (pj === (atEnd ? qs.length - 1 : 0))) return [];
    return crossings(ext, o);
  })).filter(t => t > 1e-7);
  if (!ts.length) return { error: noForwardCrossing };
  const t = Math.min(...ts);
  return { kind: 'arc', shape: si, atEnd, s, ext, t, end: pt(ext, t) };
}
export function extendPreview(shapes: SketchShape[], p: P2, tol: number, protectedShapes?: ReadonlySet<SketchShape>): P2[] | null {
  const r = reach(shapes, p, tol, protectedShapes); if ('error' in r) return null;
  if (r.kind === 'line') return [[...r.from], r.end];
  const n = Math.max(2, Math.ceil(Math.abs(r.ext.sw) * r.t / (Math.PI / 24)));
  return Array.from({ length: n + 1 }, (_, k) => pt(r.ext, r.t * k / n));
}
export function extendAt(shapes: SketchShape[], p: P2, tol: number, protectedShapes?: ReadonlySet<SketchShape>): { shapes: SketchShape[] } | { error: string } {
  const r = reach(shapes, p, tol, protectedShapes); if ('error' in r) return r;
  const sh = shapes[r.shape] as Extract<SketchShape, { kind: 'polygon' }>, n = sh.points.length, end = r.end;
  const bulges = sh.points.map((_, i) => sh.bulges?.[i] ?? 0);
  // A line's end moves along it (its bulge stays 0); an arc's end moves round its circle (its bulge grows).
  const arcBulge = (s: Extract<Piece, { kind: 'arc' }>, extra: number) => Math.round(Math.tan((s.sw + Math.sign(s.sw) * extra) / 4) * 1e9) / 1e9;
  let points = [...sh.points];
  if (r.atEnd) { points[n - 1] = end; if (r.kind === 'arc') bulges[n - 2] = arcBulge(r.s, Math.abs(r.ext.sw) * r.t); }
  else { points = [end, ...points.slice(1)]; if (r.kind === 'arc') bulges[0] = arcBulge(r.s, Math.abs(r.ext.sw) * r.t); }
  // (Kept edge lengths and the like no longer hold.)
  const beziers = sh.beziers?.some(wellFormedBezierSegment) ? sh.points.map((_, i) => cloneBez(sh.beziers?.[i])) : undefined;
  const next: SketchShape = { kind: 'polygon', points, bulges, ...(beziers ? { beziers } : {}), closed: false, ...(sh.construction ? { construction: true as const } : {}) };
  const joined = joinOpen(shapes.map((x, i) => i === r.shape ? next : x), undefined, protectedShapes);
  return { shapes: inheritIds(shapes, joined, protectedShapes) };
}

/** Splitting: the piece nearest `p` (within `tol`) gets a point there — two pieces where it was one. */
function splitTarget(shapes: SketchShape[], p: P2, tol: number, protectedShapes?: ReadonlySet<SketchShape>) {
  let best: { shape: number; piece: number; d: number } | null = null;
  shapes.forEach((shape, si) => {
    if (protectedShapes?.has(shape)) return;
    piecesOf(shape).forEach((s, pi) => { const d = distance(s, p); if (d <= tol && (!best || d < best.d)) best = { shape: si, piece: pi, d }; });
  });
  if (!best) return null;
  const b = best as { shape: number; piece: number }, s = piecesOf(shapes[b.shape])[b.piece], t = Math.max(0, Math.min(1, paramOf(s, p)));
  return { ...b, s, t };
}
export function splitPreview(shapes: SketchShape[], p: P2, tol: number, protectedShapes?: ReadonlySet<SketchShape>): P2 | null {
  const t = splitTarget(shapes, p, tol, protectedShapes); return t ? pt(t.s, t.t) : null;
}
export function splitAt(input: SketchShape[], p: P2, tol: number, protectedShapes?: ReadonlySet<SketchShape>): { shapes: SketchShape[] } | { error: string } {
  const T = splitTarget(input, p, tol, protectedShapes);
  if (!T) return { error: 'Click on a line, arc or circle of the sketch to split it there.' };
  // (Every side with its id first: the split keeps them, R10a.)
  const shapes = withIds(input, undefined, protectedShapes);
  const { shape: si, piece: pi, s, t } = T, shape = shapes[si], flag = shape.construction ? { construction: true as const } : {}, fresh = `e${nextIdOf(shapes)}`;
  const at2 = pt(s, t);
  if (shape.kind === 'circle') {
    // A circle: two half circles meeting at the point and opposite it (the first keeps the circle's id).
    const opp: P2 = [r6(2 * shape.c[0] - at2[0]), r6(2 * shape.c[1] - at2[1])];
    return { shapes: shapes.map((x, i) => i === si ? { kind: 'polygon', points: [at2, opp], bulges: [1, 1], closed: true, ids: [shape.ids![0], fresh], ...flag } : x) };
  }
  if (t < 1e-6 || t > 1 - 1e-6) return { error: 'That is already a point of the outline: split a piece away from its ends.' };
  const P = polyOf(shape)!, points = [...P.points], bulges = [...P.bulges], ids = [...shape.ids!];
  // The piece's first part keeps its id; the second, from the new point, has a new one. Every other side keeps its id,
  // and an outline's constraints and dimensions on them stay (the split piece's own length or radius goes).
  points.splice(pi + 1, 0, at2); bulges.splice(pi, 1, partBulge(s, 0, t), partBulge(s, t, 1)); ids.splice(pi + 1, 0, fresh);
  let beziers: (BezSeg | null)[] | undefined;
  if (P.beziers) {
    beziers = [...P.beziers];
    if (s.kind === 'bezier') {
      const sp = splitCubicBezier(s.a, s.cp1, s.cp2, s.b, t);
      beziers.splice(
        pi,
        1,
        { cp1: [r6(sp.left.cp1[0]), r6(sp.left.cp1[1])], cp2: [r6(sp.left.cp2[0]), r6(sp.left.cp2[1])] },
        { cp1: [r6(sp.right.cp1[0]), r6(sp.right.cp1[1])], cp2: [r6(sp.right.cp2[0]), r6(sp.right.cp2[1])] },
      );
    } else {
      beziers.splice(pi, 1, null, null);
    }
  }
  let next: SketchShape = { kind: 'polygon', points, bulges, ...(beziers?.some(Boolean) ? { beziers } : {}), closed: P.closed, ids, ...flag };
  if (shape.kind === 'polygon') next = carryPolygon(shape, next, points.map((_, j) => j <= pi ? j : j === pi + 1 ? -1 : j - 1));
  return { shapes: shapes.map((x, i) => i === si ? next : x) };
}
