import { curvePiece, curveReversed } from '../nurbs/curves/curve-segment.js';
import { curveEvaluator, makeCurve } from '../core/math.js';
import { add, cross, dot, len, scale, sub, dist, addScaled, subScaled, clamp, dir3, div3 } from '../core/vec3.js';
import type { Curve } from '../types.js';
import { type Curve3, type P3, arcAt, paramAt } from './analytic-surface.js';
import { INNER_QUARTERS } from './boolean-geometry.js';
import { lineCurve, brepGeometry } from './brep-core.js';

/** An input edge's curve between two of its parameters (either order), exactly, its ends at the stitched vertices p, q. */
function pieceOf(src: Curve, t0: number, t1: number, id: string, p: P3, q: P3): Curve {
  const piece = curvePiece(src, Math.min(t0, t1), Math.max(t0, t1), id), c = t0 <= t1 ? piece : curveReversed(piece), cp = c.controlPoints.map(x => [...x] as P3);
  cp[0] = p; cp[cp.length - 1] = q;
  // (On [0, 1], as the kernel's other edges: a walk back along a coedge then ends on its domain, not an ulp off it.)
  const lo = c.knots[0], span = c.knots[c.knots.length - 1] - lo;
  return { ...c, id, controlPoints: cp, knots: c.knots.map((k, i) => i === c.knots.length - 1 ? 1 : (k - lo) / span) };
}
/** A curve as a NURBS edge: lines degree 1; arcs rational quadratic in spans of at most a quarter turn. */
export function nurbs(k: Curve3, id: string, p: P3, q: P3, tol = 0, strict = false, endTol = tol): Curve {
  if (k.kind === 'line') return lineCurve(id, p, q);
  if (k.kind === 'param' && k.src) return pieceOf(k.src, k.t0, k.t1, id, p, q);
  if (k.kind === 'param') return fitCubic(k, id, p, q, tol, strict, endTol);
  let arc = k;
  const twoPi = Math.PI * 2;
  if (k.r > 0 && Number.isFinite(k.r) && k.sweep > 1e-6 && k.sweep < twoPi - 1e-6) {
    // Re-anchor open arcs onto the stitched vertices when both endpoints lie on the same circle,
    // preventing stale sweep/midpoint parameters when endpoints are sharper than curve-trim samples.
    const dp = sub(p, k.c), dq = sub(q, k.c), hp = dot(dp, k.n), hq = dot(dq, k.n);
    const rp = subScaled(dp, k.n, hp), rq = subScaled(dq, k.n, hq);
    const lp = len(rp), lq = len(rq), lim = Math.max(tol, endTol, 1e-12 * k.r), minR = 1e-12 * k.r;
    if (lp > minR && lq > minR && Math.abs(hp) <= lim && Math.abs(hq) <= lim && Math.abs(lp - k.r) <= lim && Math.abs(lq - k.r) <= lim) {
      const u0 = scale(rp, 1 / lp), u1 = scale(rq, 1 / lq), v0 = cross(k.n, u0);
      let sweep = Math.atan2(dot(u1, v0), dot(u1, u0));
      if (sweep < 0) sweep += twoPi;
      if (sweep > 1e-6 && sweep < twoPi - 1e-6 && Math.abs(sweep - k.sweep) * k.r <= 4 * lim) {
        arc = { kind: 'arc', c: k.c, n: k.n, r: k.r, u: u0, sweep };
      }
    }
  }
  const spans = Math.max(1, Math.ceil(arc.sweep / (Math.PI / 2) - 1e-12)), dt = arc.sweep / spans, w = Math.cos(dt / 2);
  const cp: P3[] = [p], wt = [1], knots = [0, 0, 0];
  for (let s = 0; s < spans; s++) {
    const mid = arcAt(arc, dt * (s + 0.5)), ctr = addScaled(arc.c, dir3(mid, arc.c), arc.r / w);
    cp.push(ctr, s === spans - 1 ? q : arcAt(arc, dt * (s + 1))); wt.push(w, 1);
    if (s < spans - 1) knots.push((s + 1) / spans, (s + 1) / spans);
  }
  knots.push(1, 1, 1);
  return makeCurve(id, 2, knots, cp, wt);
}

const FIT_PIECES = 16; // 49 control points: within the legacy 64-point curve profile
const FIT_REFINEMENT_PIECES: readonly number[] = Object.freeze([21, 32, 64]); // 64, 97, 193 poles (within CadNurbsLimits.maxCurvePoles = 1024)
const FIT_MAX_DEPTH = 14;
type FitTangentMode = 'five-point' | 'catmull' | 'fd';
/** 3-point Gauss–Legendre nodes and weights on [0, 1] for exact oblique-line Green's integrals in cylinder domains. */
export const GL3_U: readonly number[] = Object.freeze([0.11270166537925831, 0.5, 0.8872983346207417]);
export const GL3_W: readonly number[] = Object.freeze([0.2777777777777778, 0.4444444444444444, 0.2777777777777778]);
/** A C¹ cubic Bézier chain through the curve (Hermite data at n + 1 points), adaptively refined when a single 16-span fit exceeds `tol`. */
function fitCubic(k: Extract<Curve3, { kind: 'param' }>, id: string, p: P3, q: P3, tol: number, strict = false, endTol = tol): Curve {
  let best = fitWith(k, id, p, q, FIT_PIECES, strict, strict ? 'five-point' : 'fd');
  if (!strict) {
    if (tol > 0 && best.error > tol) {
      const five = fitWith(k, id, p, q, FIT_PIECES, false, 'five-point');
      if (five.error <= tol && five.error * 10 < best.error) best = five;
      else if (best.error > tol) {
        const cat = fitWith(k, id, p, q, FIT_PIECES, false, 'catmull');
        if (cat.error <= tol && cat.error * 10 < best.error) best = cat;
      }
    }
    return best.curve;
  }
  if (best.endShift > Math.max(tol, endTol)) {
    brepGeometry(`analytic Boolean: stitched parametric edge fit exceeds requested accuracy (t0=${k.t0}, t1=${k.t1}, achievedMM=${best.endShift}, requestedMM=${Math.max(tol, endTol)})`);
  }
  if (best.interiorError <= tol) return best.curve;
  const alt = fitWith(k, id, p, q, FIT_PIECES, true, 'catmull');
  if (alt.interiorError < best.interiorError) best = alt;
  if (best.interiorError <= tol) return best.curve;
  for (let ri = 0; ri < FIT_REFINEMENT_PIECES.length; ri++) {
    const n = FIT_REFINEMENT_PIECES[ri];
    const primary = fitWith(k, id, p, q, n, true, 'five-point');
    if (primary.interiorError < best.interiorError) best = primary;
    if (best.interiorError <= tol) return best.curve;
    const secondary = fitWith(k, id, p, q, n, true, 'catmull');
    if (secondary.interiorError < best.interiorError) best = secondary;
    if (best.interiorError <= tol) return best.curve;
  }
  brepGeometry(`analytic Boolean: stitched parametric edge fit exceeds requested accuracy (t0=${k.t0}, t1=${k.t1}, achievedMM=${best.interiorError}, requestedMM=${tol})`);
}
/** Five-point first-derivative stencils (×12h) at a grid's two ends, next to them, and inside: the strict edge fit's tangents (D175, D182). */
const FIVE_POINT_START: readonly number[] = Object.freeze([-25, 48, -36, 16, -3]);
const FIVE_POINT_SECOND: readonly number[] = Object.freeze([-3, -10, 18, -6, 1]);
const FIVE_POINT_PENULTIMATE: readonly number[] = Object.freeze([-1, 6, -18, 10, 3]);
const FIVE_POINT_END: readonly number[] = Object.freeze([3, -16, 36, -48, 25]);
const FIVE_POINT_CENTRAL: readonly number[] = Object.freeze([1, -8, 0, 8, -1]);
function fitWith(
  k: Extract<Curve3, { kind: 'param' }>,
  id: string,
  p: P3,
  q: P3,
  n: number,
  strict = false,
  mode: FitTangentMode = strict ? 'five-point' : 'fd',
): { curve: Curve; error: number; interiorError: number; endShift: number; worstSpan: number } {
  const k0 = paramAt(k, 0), k1 = paramAt(k, 1);
  const dp = sub(p, k0), dq = sub(q, k1);
  const endShift = Math.max(len(dp), len(dq));
  const blendEnds = strict && endShift > 0;
  const at = (u: number): P3 => {
    if (u <= 0) return p;
    if (u >= 1) return q;
    const base = paramAt(k, u);
    return blendEnds ? add(base, addScaled(scale(dp, 1 - u), dq, u)) : base;
  };
  const h = 1e-6;
  const d = (u: number) => {
    const ua = Math.max(0, u - h), ub = Math.min(1, u + h);
    const a = blendEnds ? at(ua) : paramAt(k, ua), b = blendEnds ? at(ub) : paramAt(k, ub);
    return scale(sub(b, a), 1 / (ub - ua));
  };
  let handles: P3[] | undefined;
  if (mode !== 'fd') {
    const samples: P3[] = [];
    for (let i = 0; i <= n; i++) samples.push(at(i / n));
    handles = [];
    if (mode === 'five-point') {
      // Fourth-order five-point tangents on the actual Bezier grid (D182).
      for (let i = 0; i <= n; i++) {
        const p0 = samples[i], start = clamp(i - 2, 0, n - 4);
        const coefficients = i === 0 ? FIVE_POINT_START : i === 1 ? FIVE_POINT_SECOND : i === n - 1 ? FIVE_POINT_PENULTIMATE : i === n ? FIVE_POINT_END : FIVE_POINT_CENTRAL;
        let hx = 0, hy = 0, hz = 0;
        for (let j = 0; j < 5; j++) { const sq = samples[start + j], w = coefficients[j] / 36; hx += (sq[0] - p0[0]) * w; hy += (sq[1] - p0[1]) * w; hz += (sq[2] - p0[2]) * w; }
        handles.push([hx, hy, hz]);
      }
    } else {
      // Local second-order Bessel / Catmull-Rom tangents.
      for (let i = 0; i <= n; i++) {
        if (i === 0) {
          const s0 = samples[0], s1 = samples[1], s2 = samples[2];
          handles.push([(-3 * s0[0] + 4 * s1[0] - s2[0]) / 6, (-3 * s0[1] + 4 * s1[1] - s2[1]) / 6, (-3 * s0[2] + 4 * s1[2] - s2[2]) / 6]);
        } else if (i === n) {
          const sn = samples[n], sm1 = samples[n - 1], sm2 = samples[n - 2];
          handles.push([(3 * sn[0] - 4 * sm1[0] + sm2[0]) / 6, (3 * sn[1] - 4 * sm1[1] + sm2[1]) / 6, (3 * sn[2] - 4 * sm1[2] + sm2[2]) / 6]);
        } else {
          const prev = samples[i - 1], next = samples[i + 1];
          handles.push([(next[0] - prev[0]) / 6, (next[1] - prev[1]) / 6, (next[2] - prev[2]) / 6]);
        }
      }
    }
  }
  {
    const cp: P3[] = [at(0)], knots = [0, 0, 0, 0];
    for (let i = 0; i < n; i++) {
      const u0 = i / n, u1 = (i + 1) / n, P0 = at(u0), P1 = at(u1), du = (u1 - u0) / 3;
      let h0 = handles ? handles[i] : scale(d(u0), du);
      let h1 = handles ? handles[i + 1] : scale(d(u1), du);
      if (!handles) {
        const chordVec = sub(P1, P0), chord = len(chordVec);
        if (len(h0) > 2 * chord) h0 = div3(chordVec, 3);
        if (len(h1) > 2 * chord) h1 = div3(chordVec, 3);
      }
      cp.push(add(P0, h0), sub(P1, h1), P1);
      if (i < n - 1) knots.push(u1, u1, u1);
    }
    knots.push(1, 1, 1, 1);
    const curve: Curve = makeCurve(id, 3, knots, cp);
    const ev = curveEvaluator(curve);
    let err = strict ? endShift : 0, interiorError = 0, worstSpan = Math.floor(n / 2), worstInterior = -1;
    for (let i = 0; i < n; i++) for (const f of INNER_QUARTERS) {
      const u = (i + f) / n, pt = ev(u);
      const interior = dist(pt, at(u));
      if (interior > interiorError) interiorError = interior;
      if (interior > worstInterior) { worstInterior = interior; worstSpan = i; }
      const dRaw = endShift > 0 && strict ? dist(pt, paramAt(k, u)) : interior;
      if (dRaw > err) err = dRaw;
    }
    return { curve, error: err, interiorError, endShift, worstSpan };
  }
}
/** A parametric curve in pieces (adaptively subdividing its parameter range) each of which one fit holds within tol. */
export function fitPieces(k: Curve3, tol: number, depth = 0, strict = false): Curve3[] {
  if (k.kind !== 'param') return [k];
  const p0 = k.at(k.t0), p1 = k.at(k.t1);
  let fit = fitWith(k, 'fit', p0, p1, FIT_PIECES, strict, strict ? 'five-point' : 'fd');
  if (fit.error <= tol) return [k];
  if (!strict) {
    // Steep parametric intersections (e.g. plane nearly parallel to cylinder axis) suffer
    // cancellation noise under h=1e-6 finite differences; switch to grid-based tangents
    // when they are >=10x more accurate and meet tol before subdividing (#5264).
    const five = fitWith(k, 'fit', p0, p1, FIT_PIECES, false, 'five-point');
    if (five.error <= tol && five.error * 10 < fit.error) return [k];
    const cat = fitWith(k, 'fit', p0, p1, FIT_PIECES, false, 'catmull');
    if (cat.error <= tol && cat.error * 10 < fit.error) return [k];
  }
  if (depth >= FIT_MAX_DEPTH || (!strict && depth >= 10)) {
    for (let ri = 0; ri < FIT_REFINEMENT_PIECES.length; ri++) {
      const n = FIT_REFINEMENT_PIECES[ri];
      const refined = fitWith(k, 'fit', p0, p1, n, strict, strict ? 'five-point' : 'catmull');
      if (refined.error < fit.error) fit = refined;
      if (fit.error <= tol) return [k];
      const alt = fitWith(k, 'fit', p0, p1, n, strict, strict ? 'catmull' : 'fd');
      if (alt.error < fit.error) fit = alt;
      if (fit.error <= tol) return [k];
    }
    if (!strict) return [k];
    brepGeometry(`analytic Boolean: parametric edge fit did not meet the requested accuracy (t0=${k.t0}, t1=${k.t1}, depth=${depth}, achievedMM=${fit.error}, requestedMM=${tol})`);
  }
  const splitFrac = depth >= 6 ? clamp((fit.worstSpan + 0.5) / FIT_PIECES, 0.25, 0.75) : 0.5;
  const m = k.t0 + (k.t1 - k.t0) * splitFrac;
  return [...fitPieces({ ...k, t1: m }, tol, depth + 1, strict), ...fitPieces({ ...k, t0: m }, tol, depth + 1, strict)];
}
