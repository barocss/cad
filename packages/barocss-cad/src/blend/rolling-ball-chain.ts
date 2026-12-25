// Rolling-ball chain path, side/sheet preparation, radius profiles, past-end marching, and contact measurement.
import { BrepError, type Brep, brepInput, isForward } from '../brep/brep-core.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import { reportStageProgress, throwIfCancelled } from '../core/cancel.js';
import { curveD1Into, curveDomain, curveEvaluator, surfaceDomain, makeSurface } from '../core/math.js';
import { finiteRuledEndContact, type FiniteRuledContactChart } from '../brep/finite-ruled-contact.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, subScaled, dotSub, clamp, dir3, neg, unitCross, lenSq, reject3, clone3 } from '../core/vec3.js';
import type { Curve, Point, Surface, XY } from '../types.js';
import { polynomialRunSurface } from './polynomial-run.js';
import type { QuarterSweepContactProof } from './rolling-contact-fit.js';
import {
  chamferSectionOf, clampU, clampV, invertOn, norm, normalOn, pointOn, sectionOf, sheetOf, solveChamferStation, solveStation,
  type Section, type SectionShape, type Sheet, type Station,
} from './rolling-ball-sheet.js';
import type { EndPlane, EndSurface } from './rolling-ball-loft.js';
import { indexById, indexFieldById } from '../core/kernel-ssot-utils.js';

import { makeDiagnostic } from '../core/barocss-error.js';

/** A closed chain of edge curves by length: its point and unit tangent at s in [0, length). */
/** `starts`: the length along the chain where each of its curves starts. */
export interface ChainPath { readonly length: number; readonly starts: readonly number[]; at(s: number): { X: Point; t: Point } }
export function chainPath(curves: readonly { curve: Curve; reversed: boolean }[], closed = true, endTangents?: readonly [Point, Point]): ChainPath {
  // (A table of lengths by parameter, 2000 a curve; a point is the curve's own at the interpolated parameter.)
  const K = 2000, rows: { s: number; k: number; t: number }[] = [], starts: number[] = [], evals = curves.map(c => curveEvaluator(c.curve)), d1s = curves.map(c => curveD1Into(c.curve));
  const domains = curves.map(c => curveDomain(c.curve));
  let s = 0;
  for (const [k, c] of curves.entries()) {
    starts.push(s);
    const [t0, t1] = domains[k];
    const par = (i: number) => {
      if (i <= 0) return c.reversed ? t1 : t0;
      if (i >= K) return c.reversed ? t0 : t1;
      const raw = c.reversed ? t1 - (t1 - t0) * i / K : t0 + (t1 - t0) * i / K;
      return Math.min(t1, Math.max(t0, raw));
    };
    const ev = evals[k];
    let prev = ev(par(0));
    for (let i = 0; i < K; i++) { rows.push({ s, k, t: par(i) }); const p = ev(par(i + 1)); s += dist(p, prev); prev = p; }
  }
  const total = s, ends = curves.map((c, k) => { const [t0, t1] = domains[k]; return c.reversed ? t0 : t1; });
  const lastPoint = evals[curves.length - 1](ends[ends.length - 1]);
  const locate = (x: number): { k: number; t: number } => {
    if (!closed && x >= total) return { k: curves.length - 1, t: ends[curves.length - 1] };
    // (Wrapped by one remainder, a negative one moved up a turn: (x % L + L) % L sends x an ulp below L to 0 — x + L
    // rounds to 2L — and an open chain's last section went to its start, the tool folding back on itself, D267.)
    const w = x % total, y = w < 0 ? w + total : w;
    let lo = 0, hi = rows.length;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (rows[m].s <= y) lo = m; else hi = m; }
    const a = rows[lo], b = rows[lo + 1] && rows[lo + 1].k === a.k ? rows[lo + 1] : { s: lo + 1 < rows.length ? rows[lo + 1].s : total, k: a.k, t: ends[a.k] };
    const f = b.s > a.s ? clamp((y - a.s) / (b.s - a.s), 0, 1) : 0;
    const [tMin, tMax] = domains[a.k];
    return { k: a.k, t: Math.min(tMax, Math.max(tMin, a.t + (b.t - a.t) * f)) };
  };
  const pointAt = (x: number): Point => {
    // (An open chain's end is its last curve's own end point, exactly: a cap there lies in the end face's plane.)
    if (!closed && x >= total) return lastPoint;
    const { k, t } = locate(x);
    return evals[k](t);
  };
  const h = 1e-6 * total;
  const d1Out = new Float64Array(6);
  const analyticCurveAt = (k: number, t: number): { X: Point; t: Point } | null => {
    if (!d1s[k](t, d1Out)) return null;
    const sgn = curves[k].reversed ? -1 : 1;
    const dx = sgn * d1Out[3], dy = sgn * d1Out[4], dz = sgn * d1Out[5];
    const mag = Math.hypot(dx, dy, dz);
    if (!(mag > 1e-14)) return null;
    return { X: clone3(d1Out), t: [dx / mag, dy / mag, dz / mag] };
  };
  // Identify interior G1 curve junctions with a C2 curvature jump (e.g. quarter-circle arc meeting a straight edge,
  // #4344) where central difference across ±h introduces an O(h) tangent bias independent of station count.
  // Smooth equal-curvature seams (e.g. split cylinder/ellipse halves) have |tFd - tAnalytic| << 1e-7 and stay untouched.
  const curvatureJumpStarts: number[] = [];
  for (let k = 1; k < starts.length; k++) {
    const sj = starts[k];
    if (!closed && !(sj > h && sj < total - h)) continue;
    const leftEnd = analyticCurveAt(k - 1, ends[k - 1]);
    const [r0, r1] = domains[k];
    const rightStart = analyticCurveAt(k, curves[k].reversed ? r1 : r0);
    if (!leftEnd || !rightStart || dist(leftEnd.t, rightStart.t) > 1e-4) continue;
    const tFd = dir3(pointAt(sj + h), pointAt(sj - h));
    const tMid = unit(add(leftEnd.t, rightStart.t));
    if (dist(tFd, tMid) > 1e-7) curvatureJumpStarts.push(sj);
  }
  const nearJunction = (x: number): boolean => {
    if (!curvatureJumpStarts.length) return false;
    const w = closed ? ((x % total) + total) % total : x;
    for (let i = 0; i < curvatureJumpStarts.length; i++) {
      const d = Math.abs(w - curvatureJumpStarts[i]);
      if (d <= 2 * h || (closed && total - d <= 2 * h)) return true;
    }
    return false;
  };
  const analyticAt = (x: number): { X: Point; t: Point } | null => {
    const { k, t } = locate(x);
    return analyticCurveAt(k, t);
  };
  if (closed) {
    return {
      length: total,
      starts,
      at: x => (nearJunction(x) ? analyticAt(x) : null) ?? { X: pointAt(x), t: dir3(pointAt(x + h), pointAt(x - h)) },
    };
  }
  // Open: one-sided at the ends, and on past them along the end tangents (where a tool runs past the body's end).
  const P0 = pointAt(0), P1 = lastPoint;
  const t0 = endTangents?.[0] ?? dir3(pointAt(h), P0), t1 = endTangents?.[1] ?? dir3(P1, pointAt(total - h));
  return {
    length: total,
    starts,
    at: x => x <= 0
      ? { X: x === 0 ? P0 : addScaled(P0, t0, x), t: t0 }
      : x >= total
        ? { X: x === total ? P1 : addScaled(P1, t1, x - total), t: t1 }
        : (nearJunction(x) ? analyticAt(x) : null) ?? { X: pointAt(x), t: dir3(pointAt(Math.min(total, x + h)), pointAt(Math.max(0, x - h))) },
  };
}

// ---- the general fillet of a closed chain (R10.2a, D89) ------------------------------------------------------------
/** Each refinement's measures, for tests and benches (unset in use). */
export let ringTrace: ((step: { stations: number; patches: number; contactMM: number; sectionMM: number; contactTangent?: number }) => void) | null = null;
export function setRingTrace(f: typeof ringTrace): void { ringTrace = f; }
/** A fixed station count (tests and benches: no refinement), or null. */
let fixedStations: number | null = null;
export function setRingStations(n: number | null): void { fixedStations = n; }
export function getFixedStations(): number | null { return fixedStations; }
/** A setback vertex corner patch report: valence, convexity, pole grid, max boundary gap, and G1 deviation vs declared angular bound. */
export interface FilletCornerReport {
  readonly vertex: string;
  readonly valence: number;
  readonly convexity: 'convex' | 'concave';
  readonly radii: readonly number[];
  readonly poleGrid: readonly [number, number];
  readonly maxEdgeGapMM: number;
  readonly maxNormalDevDeg: number;
  readonly angularBoundDeg: number;
}

/** A fillet's report: its stations and patches, how far its lofted contacts lie off their faces, the arc off the ball. */
export interface FilletReport {
  readonly edges: readonly string[]; readonly stations: number; readonly patches: number;
  /** The lofted contacts' largest distance from their faces, and the fillet's normal against theirs there (degrees). */
  readonly contact: number; readonly normal: number;
  /** The lofted sections against the true ones (at the stations between), and the solved balls' |c − p| − r. */
  readonly section: number; readonly ball: number;
  /** Native stock face ids on sides A and B of each loft patch when contact crosses onto a smooth neighbour. */
  readonly patchSupportFaces?: readonly (readonly [string, string])[];
  /** Qualified local-trim G1 setback corner patches generated on multi-edge or unequal-radius corners. */
  readonly corners?: readonly FilletCornerReport[];
}
export type Face = Brep['faces'][number];
const _curveCache = new WeakMap<Curve, { readonly ev: (t: number) => Point; readonly t0: number; readonly t1: number }>();
export function cachedCurve(c: Curve): { readonly ev: (t: number) => Point; readonly t0: number; readonly t1: number } {
  let entry = _curveCache.get(c);
  if (!entry) {
    const [t0, t1] = curveDomain(c);
    entry = { ev: curveEvaluator(c), t0, t1 };
    _curveCache.set(c, entry);
  }
  return entry;
}
export function ringBox2D(ring: readonly XY[]): readonly [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], x = p[0], y = p[1];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}
/** A face for the solve: its sheet, and its trimmed region in its (u, v) as polygons (outer first). */
export interface Side {
  readonly face: Face; readonly sheet: Sheet; readonly rings: XY[][];
  readonly ringBoxes: readonly (readonly [number, number, number, number])[]; readonly margin: number;
  readonly finiteContact?: { readonly chart: FiniteRuledContactChart; readonly rim: FiniteRuledContactChart['rims'][number]; used: boolean };
}
/** The surface carried on along each straight direction (degree 1, two rows: a plane, an extrusion, a cone's ruling) by k times its length either way — exactly the same surface, room for a tool running past the face. */
export function extendedSurface(S: Surface, k = 2): Surface {
  let P = S.controlPoints.map(r => r.map(q => [...q] as Point));
  if (S.degreeU === 1 && P.length === 2) P = [P[0].map((q, j) => subScaled(q, sub(P[1][j], q), k)), P[1].map((q, j) => addScaled(q, sub(q, P[0][j]), k))];
  if (S.degreeV === 1 && P[0].length === 2) P = P.map(r => [subScaled(r[0], sub(r[1], r[0]), k), addScaled(r[1], sub(r[1], r[0]), k)]);
  return { ...S, controlPoints: P, weights: S.weights.map(r => [...r]) };
}
/**
 * A face's surface for a tool running past it: a cylinder's whole turn about its axis, long along it (its seam opposite
 * the face's middle, so the face's region stays clear of it), facing out as the face does; else carried on along its
 * straight directions (extendedSurface).
 */
export function runSheet(body: Brep, face: Face, scaleMM: number): { sheet: Sheet; margin: number } {
  const g = faceGeometry(face, scaleMM);
  if (g.kind !== 'cylinder') {
    const original = face.surface as Surface, own = surfaceDomain(original);
    const sheet = sheetOf(polynomialRunSurface(extendedSurface(original)), face.sense);
    // A polynomial run must not widen the original trim's inside allowance.
    return { sheet, margin: 1e-7 * Math.max(own.u[1] - own.u[0], own.v[1] - own.v[0]) };
  }
  const own = sheetOf(face.surface as Surface, face.sense), mid = pointOn(own, (own.u0 + own.u1) / 2, (own.v0 + own.v1) / 2), a = unit(g.a);
  const d = sub(mid, g.c), radial = reject3(d, a), e1 = neg(unit(radial)), e2 = cross(a, e1), H = 8 * scaleMM + 10, w = Math.SQRT1_2;
  const ring: Point[] = [], wts: number[] = [];
  for (let k = 0; k < 8; k++) { const th = k * Math.PI / 4, rr = k % 2 ? g.r / w : g.r; ring.push(addScaled(scale(e1, rr * Math.cos(th)), e2, rr * Math.sin(th))); wts.push(k % 2 ? w : 1); }
  ring.push(ring[0]); wts.push(1);
  const lo = subScaled(g.c, a, H), hi = addScaled(g.c, a, H);
  const S: Surface = makeSurface('turn', 2, 1, [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1], [0, 0, 1, 1], ring.map(q => [add(lo, q), add(hi, q)]), wts.map(x => [x, x]));
  const fwd = sheetOf(S, 'forward'), n = normalOn(fwd, ...invertOn(fwd, mid)), outward = normalOn(own, (own.u0 + own.u1) / 2, (own.v0 + own.v1) / 2);
  const sheet = sheetOf(S, dot(n, outward) > 0 ? 'forward' : 'reversed');
  // Keep the whole-turn cylinder's existing allowance, independently of its authored knot domain.
  return { sheet, margin: 1e-7 * Math.max(sheet.u1 - sheet.u0, sheet.v1 - sheet.v0) };
}
export function sideOf(body: Brep, face: Face, extend = false, scaleMM = 1): Side {
  const run = extend ? runSheet(body, face, scaleMM) : null;
  const sheet = run?.sheet ?? sheetOf(face.surface as Surface, face.sense), loops = indexById(body.loops), coedges = indexById(body.coedges), edges = indexById(body.edges);
  const rings: XY[][] = [];
  const ringBoxes: (readonly [number, number, number, number])[] = [];
  for (const lid of face.loops) {
    const ring: XY[] = [];
    for (const cid of loops.get(lid)!.coedges) {
      const c = coedges.get(cid)!, e = edges.get(c.edge)!, { ev, t0, t1 } = cachedCurve(e.curve);
      const tAt = (i: number) => isForward(c) ? t0 + (t1 - t0) * i / 48 : t1 - (t1 - t0) * i / 48;
      // Invert from each coedge's interior midpoint outward so a singular pole vertex (sphere/cone apex) never traps
      // Gauss-Newton or leaks the previous coedge's degenerate longitude across the pole.
      const pts: XY[] = new Array(48);
      pts[24] = invertOn(sheet, ev(tAt(24)));
      const tolInv = 1e-4 * Math.max(1, scaleMM);
      const stepInv = (p: Point, prev: XY): XY => {
        const uv = invertOn(sheet, p, prev);
        const err = dist(pointOn(sheet, uv[0], uv[1]), p);
        if (err <= tolInv) return uv;
        const fresh = invertOn(sheet, p);
        return dist(pointOn(sheet, fresh[0], fresh[1]), p) < err ? fresh : uv;
      };
      for (let i = 25; i < 48; i++) pts[i] = stepInv(ev(tAt(i)), pts[i - 1]);
      for (let i = 23; i >= 0; i--) pts[i] = stepInv(ev(tAt(i)), pts[i + 1]);
      const endUv = stepInv(ev(tAt(48)), pts[47]);
      for (let i = 0; i < 48; i++) ring.push(pts[i]);
      ring.push(endUv);
    }
    rings.push(ring);
    ringBoxes.push(ringBox2D(ring));
  }
  const margin = run?.margin ?? 1e-7 * Math.max(sheet.u1 - sheet.u0, sheet.v1 - sheet.v0);
  return { face, sheet, rings, ringBoxes, margin };
}
/** Whether (u, v) lies inside the face's region: inside its rings an odd number of times (even-odd), off them by a margin. */
export function insideFace(side: Side, uv: XY): boolean {
  const px = uv[0], py = uv[1], rings = side.rings, boxes = side.ringBoxes;
  let inside = false;
  for (let r = 0; r < rings.length; r++) {
    const rb = boxes[r];
    if (py < rb[1] || py >= rb[3] || px < rb[0] - 1e-12 * (1 + Math.abs(rb[0])) || px > rb[2] + 1e-12 * (1 + Math.abs(rb[2]))) continue;
    const ring = rings[r];
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) inside = !inside;
    }
  }
  if (inside) return true;
  // (On a ring — a contact on the seam between two halves — counts as inside both.)
  const margin = side.margin, m2 = margin * margin;
  for (let r = 0; r < rings.length; r++) {
    const rb = boxes[r];
    if (px < rb[0] - margin || px > rb[2] + margin || py < rb[1] - margin || py > rb[3] + margin) continue;
    const ring = rings[r];
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[j], b = ring[i];
      const ax = a[0], ay = a[1], bx = b[0], by = b[1];
      if (px < (ax < bx ? ax : bx) - margin || px > (ax > bx ? ax : bx) + margin || py < (ay < by ? ay : by) - margin || py > (ay > by ? ay : by) + margin) continue;
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
      const ex = px - ax - t * dx, ey = py - ay - t * dy;
      if (ex * ex + ey * ey <= m2 && Math.hypot(ex, ey) <= margin) return true;
    }
  }
  return false;
}
/** An end the chain runs past, its normal pointing past it (away from the chain): beyond it the body has ended. */
export interface PastEnd { readonly o: Point; readonly n: Point; readonly tol: number; readonly surface?: EndSurface }
/** Signed distance of `p` past an end plane or exact curved end carrier (positive beyond the body's end). */
export function pastSignedDistance(e: { readonly o: Point; readonly n: Point; readonly surface?: EndSurface }, p: Point): number {
  const s = e.surface;
  if (!s) return dotSub(p, e.o, e.n);
  if (s.kind === 'cylinder') {
    const d = sub(p, s.c), rho = dist(d, scale(s.a, dot(d, s.a)));
    return s.inside ? rho - s.r : s.r - rho;
  }
  if (s.kind === 'cone') {
    const d = sub(p, s.c), h = dot(d, s.a), rho = dist(d, scale(s.a, h));
    const rc = s.r0 + s.slope * h;
    return (s.inside ? rho - rc : rc - rho) * s.cosHalf;
  }
  const rho = dist(p, s.c);
  return s.inside ? rho - s.r : s.r - rho;
}
/**
 * Which contacts a station checks: all of them (true), none (false), or — within reach of an end run past — all but
 * those lying past such an end (there a contact may run off its face across the end, where the body ends, but not off
 * across the face's side: a contact on the extended surface beside the face is off it, R10.4a fix, D97).
 */
export type Check = boolean | readonly PastEnd[];
/** The open chain's ends run past, oriented away from its middle `mid`. */
export function pastEnds(past: readonly (EndPlane | null)[] | undefined, mid: Point, scaleMM: number): PastEnd[] {
  const out: PastEnd[] = [];
  for (const pl of past ?? []) if (pl) { const n = unit(pl.n), m = dotSub(mid, pl.o, n); out.push({ o: pl.o, n: m > 0 ? neg(n) : n, tol: 1e-7 * scaleMM, ...(pl.surface ? { surface: pl.surface } : {}) }); }
  return out;
}
/**
 * A break at s moved on, a quarter step at a time (at most 64), until its section lies wholly beyond an end it
 * straddles; s itself where its section does not straddle one (or where it never clears).
 */
export function breakBeyond(ends: readonly PastEnd[], s: number, h: number, sectionAt: (x: number) => Section | null, moveSquare = false): number {
  const sec = sectionAt(s); if (!sec) return s;
  const pts = (q: Section) => [...q.corners, q.mid];
  for (const e of ends) {
    const d = pts(sec).map(x => pastSignedDistance(e, x)), lo = Math.min(...d), hi = Math.max(...d);
    // (Straddling it — not in it to rounding: a square end's section lies in the end plane, and on variable-radius
    // runs the patch edge stays at the end face; corner chains move square trimmed ends past the cut plane too so
    // NURBS bounds never stop short by rounding on a tangent wall. For a curved end carrier, also clear sections
    // whose contact crossed the sampled face-loop chord slightly inside the true circle/sphere radius.)
    const surfScale = e.surface ? (e.surface.kind === 'cone' ? Math.max(1, e.surface.r0) : e.surface.r) : 0;
    const near = e.surface ? Math.max(e.tol, 5e-3 * surfScale) : e.tol;
    if (!(lo < e.tol && hi > -near && (moveSquare || hi - lo > 1e3 * e.tol))) continue;
    // (Towards the side past the end: the way the chain runs out through it.)
    const ahead = sectionAt(s + h / 4), dir = ahead && Math.min(...pts(ahead).map(x => pastSignedDistance(e, x))) > lo ? 1 : -1;
    for (let k = 1; k <= 256; k++) { const x = s + dir * k * h / 4, q = sectionAt(x); if (q && pts(q).every(y => pastSignedDistance(e, y) > e.tol)) return x; }
    return s;
  }
  return s;
}
/**
 * A break at s (found between s0 and s1) moved to where one of its contacts lies exactly in an end plane run past, when
 * that contact crosses the plane between s0 and s1 and lies within 1e-4 × scale of it at s; else s.
 */
export function breakOnEnd(ends: readonly PastEnd[], s: number, s0: number, s1: number, solve: (x: number) => Station | null, scaleMM: number): number {
  const at = solve(s); if (!at) return s;
  for (const e of ends) for (const side of ['pA', 'pB'] as const) {
    const f = (st: Station | null) => st ? pastSignedDistance(e, st[side]) : NaN;
    if (Math.abs(f(at)) > 1e-4 * scaleMM) continue;
    let lo = s0, hi = s1, flo = f(solve(lo));
    if (!(flo * f(solve(hi)) < 0)) continue;
    for (let k = 0; k < 100 && hi - lo > 1e-15 * Math.max(1, Math.abs(hi)); k++) { const m = (lo + hi) / 2, fm = f(solve(m)); if (!Number.isFinite(fm)) break; if ((fm < 0) === (flo < 0)) { lo = m; flo = fm; } else hi = m; }
    return (lo + hi) / 2;
  }
  return s;
}
/**
 * Whether the contact (u, v) at p passes the check: inside its face, or beyond an end run past (by more than rounding:
 * a contact in that end's plane is checked — there it would be off its face across the side, not the end).
 */
export function contactOk(side: Side, uv: XY, p: Point, check: Check): boolean {
  if (check === false || insideFace(side, uv)) return true;
  if (check === true) return false;
  for (const e of check) if (pastSignedDistance(e, p) > e.tol) return true;
  if (side.finiteContact) {
    const { chart, rim } = side.finiteContact;
    // extendedSurface's exact degree-one k=2 map; V keeps its original native parameter.
    const original: XY = [5 * (uv[0] - chart.u[0]) / (chart.u[1] - chart.u[0]) - 2, uv[1]];
    if (finiteRuledEndContact(chart, rim, original, check)) { side.finiteContact.used = true; return true; }
  }
  return false;
}
/** Solves a station on any pair of the sides' faces (the last pair first), its contacts inside the faces they lie on. */
export function stationOn(As: Side[], Bs: Side[], last: [number, number], sigma: number, r: number, X: Point, t: Point, gA: Point, gB: Point, hintA: XY | undefined, hintB: XY | undefined, size: number, check: Check = true): { st: Station; a: number; b: number } | null {
  let best: { st: Station; a: number; b: number; cost: number } | null = null;
  for (let i = 0; i < As.length; i++) for (let j = 0; j < Bs.length; j++) {
    const a = (last[0] + i) % As.length, b = (last[1] + j) % Bs.length, A = As[a], B = Bs[b];
    const st = solveStation(A.sheet, sigma, B.sheet, sigma, r, X, t, invertOn(A.sheet, gA, i === 0 ? hintA : undefined), invertOn(B.sheet, gB, j === 0 ? hintB : undefined), size);
    if (!st || !contactOk(A, st.uvA, st.pA, check) || !contactOk(B, st.uvB, st.pB, check)) continue;
    const cost = dist(st.pA, gA) + dist(st.pB, gB);
    // Fast-path when staying continuously on the previous face pair; when crossing a seam (or if
    // the previous face pair jumped to a distant branch on a closed tube/pipe), pick the closest
    // continuous branch to (gA, gB) so closed tubes/pipes never jump to the far wall.
    if (i === 0 && j === 0 && cost <= 2 * r) return { st, a, b };
    if (!best || cost < best.cost) best = { st, a, b, cost };
  }
  return best ? { st: best.st, a: best.a, b: best.b } : null;
}
/**
 * The fillet tool of a chain between the faces on its two sides: stations from about one per r/4 of its length, refined
 * until the lofted contacts lie within `tolMM` of their faces (refused past 4096), each solved on the face it falls on
 * (refused when it falls off them all: the fillet would run off its faces). A closed chain makes a ring; an open one a
 * capped tool, run on past an end by `past` (the body ends there: the Boolean trims it) or stopped at it.
 */
/** The radius at a point of a chain (R10.5, D100). */
export interface RadiusAt { readonly at: Point; readonly radius: number }
/** A radius along a chain by arc length: knots and values, their slopes (C¹ cubic Hermite), the chain's length. */
export interface RadiusProfile { readonly x: number[]; readonly y: number[]; readonly m: number[]; readonly L: number; readonly closed: boolean; readonly min: number; readonly max: number }
/**
 * The radius profile through the given points, each placed at the chain's nearest point (it must lie on the chain, to
 * within 1e-6 of the model's size): shape-preserving (Fritsch–Carlson) cubic Hermite in arc length, so the radius never
 * overshoots the values given; on an open chain constant before the first point and after the last, on a closed one
 * periodic. Two points: linear between them.
 */
export function radiusProfile(path: ChainPath, closed: boolean, radii: readonly RadiusAt[], scaleMM: number, name: string): RadiusProfile {
  const L = path.length, N = 1024, pts: { x: number; y: number }[] = [];
  for (const { at, radius } of radii) {
    let x0 = 0, d0 = Infinity;
    for (let i = 0; i <= N; i++) { const x = L * i / N, d = dist(path.at(x).X, at); if (d < d0) { d0 = d; x0 = x; } }
    let lo = Math.max(0, x0 - L / N), hi = Math.min(L, x0 + L / N);
    for (let k = 0; k < 80; k++) { const m1 = lo + (hi - lo) * 0.382, m2 = lo + (hi - lo) * 0.618; if (dist(path.at(m1).X, at) < dist(path.at(m2).X, at)) hi = m2; else lo = m1; }
    const x = (lo + hi) / 2, d = dist(path.at(x).X, at);
    if (d > 1e-6 * scaleMM) brepInput(`SELECTION: edge ${name}: the radius point (${at.map(q => +q.toFixed(6)).join(', ')}) is ${+d.toFixed(6)} mm off the chain; a variable radius is given at points of the edges it rounds`);
    pts.push({ x: closed && x >= L - 1e-9 * L ? 0 : x, y: radius });
  }
  pts.sort((p, q) => p.x - q.x);
  for (let k = 1; k < pts.length; k++) if (pts[k].x - pts[k - 1].x <= 1e-9 * L) brepInput(`SELECTION: edge ${name}: two radius points lie at one place on the chain`);
  // (Closed: one period, the last point repeated a period before the first and the first a period after the last.)
  const x = closed ? [pts[pts.length - 1].x - L, ...pts.map(p => p.x), pts[0].x + L] : pts.map(p => p.x), y = closed ? [pts[pts.length - 1].y, ...pts.map(p => p.y), pts[0].y] : pts.map(p => p.y);
  const n = x.length, d = Array.from({ length: n - 1 }, (_, k) => (y[k + 1] - y[k]) / (x[k + 1] - x[k])), m = new Array<number>(n).fill(0);
  // (One point on this chain — the others on another: the radius there, constant.)
  if (n === 1) return { x, y, m, L, closed, min: y[0], max: y[0] };
  // (Closed: the secants on either side of a knot are its neighbours' round the loop, so the repeated end knots get the
  // slopes of the points they repeat.)
  for (let k = 0; k < n; k++) {
    const a = k > 0 ? d[k - 1] : closed ? d[n - 3] : d[0], b = k < n - 1 ? d[k] : closed ? d[1] : d[n - 2];
    m[k] = n === 2 ? d[0] : a * b <= 0 ? 0 : !closed && (k === 0 || k === n - 1) ? (k === 0 ? b : a) : (a + b) / 2;
  }
  for (let k = 0; k < n - 1; k++) {
    if (d[k] === 0) { m[k] = 0; m[k + 1] = 0; continue; }
    const al = m[k] / d[k], be = m[k + 1] / d[k], t = al * al + be * be;
    if (t > 9) { const tau = 3 / Math.sqrt(t); m[k] = tau * al * d[k]; m[k + 1] = tau * be * d[k]; }
  }
  // (A repeated knot keeps one slope, the smaller — still monotone on both its segments — so the loop is C¹ there too.)
  if (closed) for (const [i, j] of [[0, n - 2], [1, n - 1]]) { const v = Math.abs(m[i]) < Math.abs(m[j]) ? m[i] : m[j]; m[i] = v; m[j] = v; }
  const prof = { x, y, m, L, closed, min: Math.min(...y), max: Math.max(...y) };
  // (Carried on at its end slopes to the chain's ends, it must stay positive there, and within the radii given.)
  if (!closed) for (const e of [0, L]) { const v = radiusOn(prof, e); if (!(v > 0.5 * prof.min + 1e-12)) brepInput(`PARAMETER: edge ${name}: the radius, carried on past its outer points at their slope, falls to ${+v.toFixed(6)} mm by the chain's end; give the radius at its ends`); }
  return { ...prof, min: Math.min(prof.min, ...(closed ? [] : [radiusOn(prof, 0), radiusOn(prof, L)])), max: Math.max(prof.max, ...(closed ? [] : [radiusOn(prof, 0), radiusOn(prof, L)])) };
}
/**
 * The profile's radius at arc length s along the chain. Beyond an open chain's outer points it goes on at its end slope
 * (C¹: held flat there, the slope's jump would sit in a patch of the loft), but no lower than half its least value —
 * past the chain's ends, where the tool runs on to be trimmed.
 */
export function radiusOn(p: RadiusProfile, s: number): number {
  let u = s;
  if (p.closed) { u = ((s % p.L) + p.L) % p.L; if (u < p.x[0]) u += p.L; }
  const n = p.x.length;
  if (u <= p.x[0]) return Math.max(0.5 * p.min, p.y[0] + p.m[0] * (u - p.x[0]));
  if (u >= p.x[n - 1]) return Math.max(0.5 * p.min, p.y[n - 1] + p.m[n - 1] * (u - p.x[n - 1]));
  let k = 0; while (k < n - 2 && u > p.x[k + 1]) k++;
  const h = p.x[k + 1] - p.x[k], t = (u - p.x[k]) / h, t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * p.y[k] + (t3 - 2 * t2 + t) * h * p.m[k] + (-2 * t3 + 3 * t2) * p.y[k + 1] + (t3 - t2) * h * p.m[k + 1];
}
/**
 * Where the ball leaves a face at one of its edges and rolls round that edge onto the next face (R10.3a, D92): between
 * the loop's curve `after` and the next, which meet at an inside corner of the face they share. The edge (`edge`, not
 * finished) joins the faces `before` and `next` on side `side`; the ball keeps touching `shared`, on the other side.
 */
/** General curved-face chamfer legs along side A and side B (or distance + bevel angle in degrees). */
export interface RingChamfer {
  readonly dA: number;
  readonly dB: number;
  readonly angle?: number;
  readonly firstIsA?: boolean;
}
export interface CornerInput { readonly after: number; readonly side: 'A' | 'B'; readonly shared: Face; readonly edge: Curve; readonly before: Face; readonly next: Face }
export interface RingInput { readonly loop: readonly { curve: Curve; reversed: boolean }[]; readonly facesOf?: readonly (readonly string[])[]; readonly noCliffs?: boolean; readonly names: readonly string[]; readonly sideA: readonly Face[]; readonly sideB: readonly Face[]; readonly start: { wA: Point; wB: Point }; readonly convex: boolean; readonly r: number; readonly id: string; readonly scaleMM: number; readonly tolMM: number; readonly sectionTolMM?: number; readonly closed?: boolean; readonly past?: readonly (EndPlane | null)[]; readonly corners?: readonly CornerInput[]; /** A variable radius (R10.5, D100): the radius at points of the chain, `r` their largest. */ readonly radii?: readonly RadiusAt[]; /** The section's shape (R10.5b, D103): circular when absent. */ readonly shape?: SectionShape; /** General curved-face chamfer specification (ruled bevel instead of rolling-ball fillet). */ readonly chamfer?: RingChamfer; /** Which ends run past are cut by their plane (a clipped tool), not trimmed by the Boolean. */ readonly clipped?: readonly [boolean, boolean]; /** Exact along-chain tangents where the end sections are already in the stock end planes. */ readonly endTangents?: readonly [Point, Point]; /** Optional continuity refinement of an already supported complete quarter-Sweep rim. */ readonly quarterSweepContact?: QuarterSweepContactProof }

/** Between two junction points (their tangents scaled by the arc between them, signed `span`): cubic Hermite at u. */
export function hermiteStation(a: { X: Point; t: Point }, b: { X: Point; t: Point }, u: number, span: number): { X: Point; t: Point } {
  const h00 = 2 * u ** 3 - 3 * u * u + 1, h10 = u ** 3 - 2 * u * u + u, h01 = -2 * u ** 3 + 3 * u * u, h11 = u ** 3 - u * u;
  const d00 = 6 * u * u - 6 * u, d10 = 3 * u * u - 4 * u + 1, d01 = -6 * u * u + 6 * u, d11 = 3 * u * u - 2 * u;
  const ta = scale(a.t, span), tb = scale(b.t, span);
  const X = add(addScaled(scale(a.X, h00), ta, h10), addScaled(scale(b.X, h01), tb, h11));
  const d = add(addScaled(scale(a.X, d00), ta, d10), addScaled(scale(b.X, d01), tb, d11));
  return { X, t: unit(len(d) > 0 ? scale(d, Math.sign(span) || 1) : a.t) };
}
/** Each end's junction marched past it (R10.2b): its points by length along the chain, beyond 0 and beyond L. */
export type Ext = { s: number; X: Point; t: Point }[][];
/** The chain at x — past an open chain's end, along its marched junction (Hermite between the points). */
export function pastAt(path: ChainPath, closed: boolean, ext: Ext, x: number): { X: Point; t: Point } {
  const L = path.length;
  if (closed || (x >= 0 && x <= L)) return path.at(x);
  const k = x > L ? 1 : 0, list = ext[k], from = k ? { s: L, ...path.at(L) } : { s: 0, ...path.at(0) }, d = Math.abs(x - from.s);
  let a = from;
  for (const b of list) {
    const db = Math.abs(b.s - from.s);
    if (db >= d) { const span = db - Math.abs(a.s - from.s), u = span > 0 ? (d - Math.abs(a.s - from.s)) / span : 0, sg = k ? 1 : -1; return hermiteStation(a, b, u, span * sg); }
    a = b;
  }
  return { X: addScaled(a.X, a.t, x - a.s), t: a.t };
}
export type FirstStation = { st: Station; a: number; b: number; s: number };
/**
 * An open chain run past end k (R10.2b): on, a step h at a time, along the faces' own junction (their extended
 * surfaces: a ball of radius 0 a step on, on whichever of their faces it falls), until the section lies beyond the end's
 * plane (the body ends there; the Boolean trims the tool). The stations go into `first` (before its start, or after its
 * end); returns where the run stops. Refused where the ball no longer touches both faces first.
 */
export function marchPast(k: 0 | 1, plane: EndPlane, o: { path: ChainPath; ext: Ext; As: readonly Side[]; Bs: readonly Side[]; first: FirstStation[]; solveAt: (x: number, prev: FirstStation | undefined, check: Check) => { st: Station; a: number; b: number } | null; sigma: number; r: number; g: number; h: number; N0: number; scaleMM: number; name: string; leaves: (x: number) => Error; sectionOfSt?: (st: Station) => Section | null }): number {
  const { path, ext, As, Bs, first, sigma, r, g, h, scaleMM } = o, L = path.length;
  // (The end's side away from the chain: past it the section is clear of the body.)
  const away = dot(plane.n, sub(path.at(L / 2).X, plane.o)) < 0 ? plane.n : neg(plane.n);
  const endObj = { o: plane.o, n: away, surface: plane.surface };
  const clear = (sec: Section) => [...sec.corners, sec.mid].every(p => pastSignedDistance(endObj, p) > 1e-9 * scaleMM);
  for (let step = 1; ; step++) {
    throwIfCancelled();
    if ((step & 3) === 1) reportStageProgress('Fillet', step, Math.max(1, 4 * o.N0), o.name);
    if (step > 4 * o.N0) throw o.leaves(k ? L : 0);
    const x = k ? L + step * h : -step * h, prev = k ? first.at(-1)! : first[0], last = ext[k].at(-1) ?? { s: k ? L : 0, ...path.at(k ? L : 0) };
    const sgn = k ? 1 : -1, guess = addScaled(last.X, last.t, sgn * h);
    let j0: Station | null = null;
    for (const A of As) { for (const B of Bs) { j0 = solveStation(A.sheet, 1, B.sheet, 1, 0, guess, last.t, invertOn(A.sheet, guess), invertOn(B.sheet, guess), scaleMM); if (j0) break; } if (j0) break; }
    const tj = j0 && unitCross(j0.nA, j0.nB), t1 = tj && (dot(tj, last.t) < 0 ? neg(tj) : tj);
    if (j0 && t1) ext[k].push({ s: x, X: j0.c, t: t1 });
    const got = j0 && o.solveAt(x, prev, false), sec = got && (o.sectionOfSt ? o.sectionOfSt(got.st) : sectionOf(got.st, sigma, sigma, r, g));
    if (!got || !sec) {
      const loc = pastAt(path, false, ext, x).X;
      brepInput(`PARAMETER: [CONTACT_LEAVES_FACE] edge ${o.name}: past its end the fillet's faces part before its section clears the body's end (near ${loc.map(q => +q.toFixed(3)).join(', ')}); ending it there arrives with R10.4`, undefined, undefined, makeDiagnostic('CONTACT_LEAVES_FACE', [o.name], 'At this radius the round would roll onto the next face. Use a smaller radius, or round that edge first.', r, undefined, 'mm', [+loc[0].toFixed(3), +loc[1].toFixed(3), +loc[2].toFixed(3)]));
    }
    if (k) first.push({ ...got, s: x }); else first.unshift({ ...got, s: x });
    if (clear(sec)) return x;
  }
}

/**
 * The lofted contacts against their supports halfway between stations. At a smooth transition each patch uses its
 * solved pair; where no pair is supplied the nearest side surface is used. Measure the distance and the
 * angle between the fillet's normal and that face's there (G1 to within it). A contact on one of `edges` (where the ball
 * rolls round an edge, R10.3) has no face to be tangent to: its distance counts, its angle does not.
 */
export function contactsOf(brep: Brep, id: string, As: readonly Side[], Bs: readonly Side[], edges: readonly Curve[], patchSheets?: readonly (readonly [Sheet, Sheet])[]): { contact: number; turn: number; patchContacts: number[] } {
  let contact = 0, turn = 0;
  const allA = As.map(side => side.sheet), allB = Bs.map(side => side.sheet);
  const faces = brep.faces.filter(face => face.name === `${id}.face`);
  const patchContacts = new Array<number>(faces.length).fill(0);
  for (const [index, f] of faces.entries()) {
    const sheet = sheetOf(f.surface as Surface, 'forward'), spans = (f.surface as Surface).controlPoints[0].length - 3;
    const owners = patchSheets?.[index];
    const supports = owners ? [[owners[1]], [owners[0]]] : [allB, allA];
    for (let k = 0; k < spans; k++) for (const [u, sides] of supports.entries()) {
      const v = (k + 0.5) / spans, x = pointOn(sheet, u, v), near = sides.map(side => {
        const q = invertOn(side, x);
        return { d: dist(pointOn(side, ...q), x), n: normalOn(side, ...q) };
      }).sort((a, b) => a.d - b.d)[0];
      contact = Math.max(contact, near.d);
      if (near.d > patchContacts[index]) patchContacts[index] = near.d;
      if (edges.some(c => curveDistance(c, x) <= 1e-6)) continue;
      turn = Math.max(turn, Math.acos(Math.min(1, Math.abs(dot(normalOn(sheet, u, v), near.n)))));
    }
  }
  return { contact, turn, patchContacts };
}
/** How far x lies from a curve (its nearest point by a coarse search and Newton). */
export function curveDistance(c: Curve, x: Point): number { const { ev } = cachedCurve(c), t = footOn(c, x); return dist(ev(t), x); }
/** The parameter of the curve's point nearest x: the best of 32 samples, then Newton on (C − x)·C′ (clamped). */
export function footOn(c: Curve, x: Point, hint?: number): number {
  const { ev, t0, t1 } = cachedCurve(c);
  let t = hint ?? t0;
  if (hint === undefined) { let best = Infinity; for (let i = 0; i <= 32; i++) { const s = t0 + (t1 - t0) * i / 32, d = dist(ev(s), x); if (d < best) { best = d; t = s; } } }
  const h = 1e-6 * (t1 - t0);
  for (let k = 0; k < 30; k++) {
    const p = ev(t), a = Math.max(t0, t - h), b = Math.min(t1, t + h), d1 = scale(sub(ev(b), ev(a)), 1 / (b - a));
    const f = dotSub(p, x, d1), g = lenSq(d1);
    if (!(g > 0)) break;
    const next = Math.min(t1, Math.max(t0, t - f / g));
    if (Math.abs(next - t) <= 1e-15 * (t1 - t0 + 1)) { t = next; break; }
    t = next;
  }
  return t;
}
/** C′(t) by differences (central, one-sided at the domain's ends). */
export function curveTangent(c: Curve, t: number): Point {
  const { ev, t0, t1 } = cachedCurve(c), h = 1e-6 * (t1 - t0), a = Math.max(t0, t - h), b = Math.min(t1, t + h);
  return scale(sub(ev(b), ev(a)), 1 / (b - a));
}
/**
 * The sides grown by the faces that go on smoothly from the last contacts' faces (R10.4a, D95): across an edge of that
 * face whose two faces share their normal there (a round already made, its tangent faces), the face beyond — not yet on
 * either side. Returns whether any was added.
 */
export function growSides(body: Brep, As: Side[], Bs: Side[], last: { a: number; b: number }, extend: boolean, scaleMM: number): boolean {
  const loops = indexById(body.loops), faceOfLoop = indexFieldById(body.loops, 'face'), byId = indexById(body.faces);
  const facesOfEdge = new Map<string, string[]>();
  for (const c of body.coedges) {
    let list = facesOfEdge.get(c.edge);
    if (!list) { list = []; facesOfEdge.set(c.edge, list); }
    list.push(faceOfLoop.get(c.loop)!);
  }
  const known = new Set([...As, ...Bs].map(sd => sd.face.id)), coedges = indexById(body.coedges), edges = indexById(body.edges);
  let added = false;
  // (From the last contacts' faces first; at the chain's start, or where that adds nothing, from every face of the side.)
  for (const [list, idx] of [[As, last.a], [Bs, last.b]] as const) for (const face of [list[idx].face, ...list.map(sd => sd.face)]) {
    if (added && face !== list[idx].face) break;
    for (const lid of face.loops) for (const cid of loops.get(lid)!.coedges) {
      const e = edges.get(coedges.get(cid)!.edge)!, other = (facesOfEdge.get(e.id) ?? []).find(f => f !== face.id);
      if (!other || known.has(other)) continue;
      const { ev, t0, t1 } = cachedCurve(e.curve), x = ev((t0 + t1) / 2), g = byId.get(other)!;
      const s1 = sheetOf(face.surface as Surface, face.sense), s2 = sheetOf(g.surface as Surface, g.sense);
      if (dist(normalOn(s1, ...invertOn(s1, x)), normalOn(s2, ...invertOn(s2, x))) > 5e-3) continue;
      list.push(sideOf(body, g, extend, scaleMM)); known.add(other); added = true;
    }
  }
  return added;
}
/** Inside the face's region with no margin (the bisection's test: on the seam counts as off). */
export function strictlyInside(side: Side, uv: XY): boolean {
  const px = uv[0], py = uv[1], rings = side.rings, boxes = side.ringBoxes;
  let inside = false;
  for (let r = 0; r < rings.length; r++) {
    const rb = boxes[r];
    if (py < rb[1] || py >= rb[3] || px < rb[0] - 1e-12 * (1 + Math.abs(rb[0])) || px > rb[2] + 1e-12 * (1 + Math.abs(rb[2]))) continue;
    const ring = rings[r];
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}
