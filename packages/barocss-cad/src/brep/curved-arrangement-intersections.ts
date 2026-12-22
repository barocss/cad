import { linearToleranceMM } from '../numeric-policy.js';
import { kernelRefusal } from '../core/barocss-error.js';
import { ToleranceLedger, type TolerancePolicyMode } from '../exact-proof/certified-predicates.js';
import { evaluateNurbs2D1 } from '../nurbs/curves/nurbs-subcurve-2d.js';
import type { XY } from '../types.js';
import { type CurveSegment2, TWO_PI, type ParamCurve, segStart, segEnd, segAt, segAtInto, _isP, _isPu, _isQ, _isQv, segPart, nurbsHullOf, hullsSeparated, segmentConvexHull, polyline, samples, surelyOff, CURVE_SAMPLES, liesAlong, paramOf, hypotWithin, pointWithinSegXY, pointWithinSeg, segDistance, _lvPrev, _lvCur } from './curved-arrangement-primitives.js';
let _bMinX = new Float64Array(128), _bMaxX = new Float64Array(128);
let _bMinY = new Float64Array(128), _bMaxY = new Float64Array(128);
function leavesAwayFromEnds(s: CurveSegment2, t: CurveSegment2, e: XY, ue: number, from: number, eps: number, t0: XY, t1: XY): boolean {
  const dir = ue === 0 ? 1 : -1;
  segAtInto(s, ue + dir * from, _lvPrev);
  for (let k = 1; k <= 64; k++) {
    const x = from + (1 - from) * k / 64;
    segAtInto(s, ue + dir * x, _lvCur);
    if (!pointWithinSegXY(t, _lvCur[0], _lvCur[1], eps)) {
      const step = Math.hypot(_lvCur[0] - _lvPrev[0], _lvCur[1] - _lvPrev[1]) + eps;
      if (Math.hypot(t0[0] - e[0], t0[1] - e[1]) > eps && hypotWithin(t0[0] - _lvPrev[0], t0[1] - _lvPrev[1], step)) return false;
      if (Math.hypot(t1[0] - e[0], t1[1] - e[1]) > eps && hypotWithin(t1[0] - _lvPrev[0], t1[1] - _lvPrev[1], step)) return false;
      return true;
    }
    _lvPrev[0] = _lvCur[0]; _lvPrev[1] = _lvCur[1];
  }
  return false;
}
/**
 * Points shared by two segments where they run along each other (a curve and its copy over part of its length: two faces'
 * sections by one plane, D152): only the ends of each such run. Between consecutive points along s, the middle of s lying on t
 * makes them one run; its inner points were "crossings" found all along it, each a split of both curves into slivers.
 */
function overlapEnds(s: CurveSegment2, t: CurveSegment2, points: XY[], eps: number): XY[] {
  if (points.length < 3) return points;
  const at = points.map(p => ({ p, u: paramOf(s, p) })).sort((a, b) => a.u - b.u);
  const along = at.slice(0, -1).map((a, i) => { const q = segAt(s, (a.u + at[i + 1].u) / 2); return pointWithinSeg(t, q, eps); });
  return at.filter((_, i) => !(i > 0 && i < at.length - 1 && along[i - 1] && along[i])).map(a => a.p);
}
/**
 * A curve's polyline (n chords, `P`) with each chord within its own length of `line` (its middle beside the line's
 * length) cut in eighths, and the parameters of its points (RB K9, D187).
 */
function grazePolyline(seg: CurveSegment2, P: readonly XY[], n: number, line: Extract<CurveSegment2, { kind: 'line' }>): { points: XY[]; us: number[] } {
  const dx = line.b[0] - line.a[0], dy = line.b[1] - line.a[1], l = Math.hypot(dx, dy), points: XY[] = [P[0]], us: number[] = [0];
  for (let i = 0; i < n; i++) {
    const a = P[i], b = P[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l > 0 && L > 0) {
      const sa = (dx * (a[1] - line.a[1]) - dy * (a[0] - line.a[0])) / l, sb = (dx * (b[1] - line.a[1]) - dy * (b[0] - line.a[0])) / l;
      // (Along the line's own length, not its extension: the chord's middle projects within it.)
      const f = ((a[0] + b[0]) / 2 - line.a[0]) * dx / (l * l) + ((a[1] + b[1]) / 2 - line.a[1]) * dy / (l * l);
      if (Math.min(Math.abs(sa), Math.abs(sb)) <= L && f >= 0 && f <= 1) for (let k = 1; k < 8; k++) { const u = (i + k / 8) / n; points.push(segAt(seg, u)); us.push(u); }
    }
    points.push(b); us.push((i + 1) / n);
  }
  return { points, us };
}
/**
 * The points where `curve` crosses `line`: its signed distance bisected between the refined points where it changes sign
 * (D187). Where both sides lie within `eps` of the line the curve runs along it (an overlap, its ends found apart): no
 * crossing there; a sample exactly on the line, coming from off it, is one.
 */
function grazeCrossings(curve: CurveSegment2, line: Extract<CurveSegment2, { kind: 'line' }>, R: { points: XY[]; us: number[] }, eps: number): XY[] {
  const dx = line.b[0] - line.a[0], dy = line.b[1] - line.a[1], l = Math.hypot(dx, dy), out: XY[] = [];
  if (!(l > 0)) return out;
  let lastU = R.us[0], lastD = (dx * (R.points[0][1] - line.a[1]) - dy * (R.points[0][0] - line.a[0])) / l;
  for (let i = 1; i < R.points.length; i++) {
    const p = R.points[i], d = (dx * (p[1] - line.a[1]) - dy * (p[0] - line.a[0])) / l, u = R.us[i];
    if (Math.abs(d) <= eps && Math.abs(lastD) <= eps) { lastU = u; lastD = d; continue; }
    if (d === 0) out.push(p);
    else if (lastD !== 0 && (d > 0) !== (lastD > 0)) {
      let lo = lastU, hi = u, dl = lastD;
      for (let it = 0; it < 60; it++) {
        const m = (lo + hi) / 2;
        segAtInto(curve, m, _lvCur);
        const dm = (dx * (_lvCur[1] - line.a[1]) - dy * (_lvCur[0] - line.a[0])) / l;
        if (dm === 0) { lo = hi = m; break; }
        if ((dm > 0) === (dl > 0)) { lo = m; dl = dm; } else hi = m;
      }
      out.push(segAt(curve, (lo + hi) / 2));
    }
    lastU = u; lastD = d;
  }
  return out;
}
/**
 * Whether s crosses t at (u on s, v on t): s's points a little before and after u (1e-3 of its parameter, inside it) lie
 * on opposite sides of t's tangent line there, each more than eps off it.
 */
function crossesAt(s: CurveSegment2, t: CurveSegment2, u: number, v: number, eps: number): boolean {
  const Q = segAt(t, v), Q1 = segAt(t, Math.min(1, v + 1e-6)), Q0 = segAt(t, Math.max(0, v - 1e-6)), tx = Q1[0] - Q0[0], ty = Q1[1] - Q0[1], l = Math.hypot(tx, ty);
  if (!(l > 0)) return false;
  const a = segAt(s, Math.max(0, u - 1e-3)), b = segAt(s, Math.min(1, u + 1e-3));
  const da = (tx * (a[1] - Q[1]) - ty * (a[0] - Q[0])) / l, db = (tx * (b[1] - Q[1]) - ty * (b[0] - Q[0])) / l;
  return Math.abs(da) > eps && Math.abs(db) > eps && (da > 0) !== (db > 0);
}
function pushIntersectionEnds(s: CurveSegment2, t: CurveSegment2, eps: number, out: XY[]): void {
  const s0 = segStart(s), s1 = segEnd(s), t0 = segStart(t), t1 = segEnd(t);
  if (pointWithinSeg(t, s0, eps) && pointWithinSeg(s, s0, eps)) out.push(s0);
  if (pointWithinSeg(t, s1, eps) && pointWithinSeg(s, s1, eps)) out.push(s1);
  if (pointWithinSeg(s, t0, eps) && pointWithinSeg(t, t0, eps)) out.push(t0);
  if (pointWithinSeg(s, t1, eps) && pointWithinSeg(t, t1, eps)) out.push(t1);
}
export function intersectSegments(s: CurveSegment2, t: CurveSegment2, eps: number, graze = false): XY[] {
  const out: XY[] = [];
  if (s.kind === 'curve' || t.kind === 'curve') {
    // Fast NURBS control-polygon convex-hull pruning via 2D SAT (#1543).
    if ((s.kind === 'curve' && s.nurbs) || (t.kind === 'curve' && t.nurbs)) {
      if (hullsSeparated(segmentConvexHull(s), segmentConvexHull(t), 2 * eps)) return out;
    }
    // (One lying along the other — every one of its 65 samples within eps of it: a contact curve cut twice, from the face
    // that made it and from a coincident face's boundary — shares with it only the ends of their run. The search below
    // found points all along such a pair, each tested for a touch by walking the rest of the curve, and overlapEnds then
    // dropped them all: 93 % of a face-fillet restore's arrangement time, for the same points within eps.)
    if (liesAlong(s, t, eps) || liesAlong(t, s, eps)) { pushIntersectionEnds(s, t, eps, out); return overlapEnds(s, t, out, eps); }
    // Polyline crossings refined by Newton's method on A(u) − B(v) = 0.
    const ns = s.kind === 'line' ? 1 : s.kind === 'curve' ? CURVE_SAMPLES : Math.max(4, Math.ceil(Math.abs(s.sweep) / (Math.PI / 32)));
    const nt = t.kind === 'line' ? 1 : t.kind === 'curve' ? CURVE_SAMPLES : Math.max(4, Math.ceil(Math.abs(t.sweep) / (Math.PI / 32)));
    const A0 = polyline(s, ns), B0 = polyline(t, nt);
    // (`graze`, a curve against a line: the curve's signed distance from the line, on its polyline with each chord within
    // its own length of the line cut in eighths, bisected at each change of sign. The curve can cross the line twice
    // inside one chord — a shallow graze of 10 µm over 0.6 mm, 1 µm over 0.16 mm, crossing at 3e-5 rad — where the
    // chord misses both and Newton, so near tangency, lands both seeds on one root. RB K9, D187.)
    if (graze && (s.kind === 'line') !== (t.kind === 'line')) {
      const curve = s.kind === 'line' ? t : s, line = (s.kind === 'line' ? s : t) as Extract<CurveSegment2, { kind: 'line' }>;
      const R = grazePolyline(curve, curve === s ? A0 : B0, curve === s ? ns : nt, line);
      const gc = grazeCrossings(curve, line, R, eps);
      for (let i = 0; i < gc.length; i++) { const p = gc[i]; if (pointWithinSeg(s, p, eps) && pointWithinSeg(t, p, eps)) out.push(p); }
      pushIntersectionEnds(s, t, eps, out); return overlapEnds(s, t, out, eps);
    }
    const A = A0, B = B0;
    // Precompute 0.26-padded chord AABBs of B into reusable scratch buffers to reject >98% of non-overlapping chord pairs with zero allocations.
    if (nt > _bMinX.length) {
      _bMinX = new Float64Array(nt); _bMaxX = new Float64Array(nt);
      _bMinY = new Float64Array(nt); _bMaxY = new Float64Array(nt);
    }
    const bMinX = _bMinX, bMaxX = _bMaxX, bMinY = _bMinY, bMaxY = _bMaxY;
    for (let j = 0; j < nt; j++) {
      const rx = B[j][0], ry = B[j][1], wx = B[j + 1][0], wy = B[j + 1][1];
      const padX = Math.abs(wx - rx) * 0.26, padY = Math.abs(wy - ry) * 0.26;
      bMinX[j] = (rx < wx ? rx : wx) - padX; bMaxX[j] = (rx > wx ? rx : wx) + padX;
      bMinY[j] = (ry < wy ? ry : wy) - padY; bMaxY[j] = (ry > wy ? ry : wy) + padY;
    }
    const sNurbs = s.kind === 'curve' && s.nurbs ? s.nurbs : null;
    const tNurbs = t.kind === 'curve' && t.nurbs ? t.nurbs : null;
    const dtS = sNurbs ? (s as ParamCurve).t1 - (s as ParamCurve).t0 : 0;
    const dtT = tNurbs ? (t as ParamCurve).t1 - (t as ParamCurve).t0 : 0;
    const sT0 = sNurbs ? (s as ParamCurve).t0 : 0;
    const tT0 = tNurbs ? (t as ParamCurve).t0 : 0;
    // Precompute endpoints and lazy end-on-other flags once per intersectSegments(s, t) call.
    const s0 = segStart(s), s1 = segEnd(s), t0 = segStart(t), t1 = segEnd(t);
    let s0OnT: boolean | undefined, s1OnT: boolean | undefined, t0OnS: boolean | undefined, t1OnS: boolean | undefined;
    const rejected: XY[] = [];
    const checkTouchST = (u: number, m: XY): boolean => {
      const mx = m[0], my = m[1];
      if (hypotWithin(s0[0] - mx, s0[1] - my, eps) || hypotWithin(s1[0] - mx, s1[1] - my, eps)
        || hypotWithin(t0[0] - mx, t0[1] - my, eps) || hypotWithin(t1[0] - mx, t1[1] - my, eps)) return false;
      if (u <= 0.25) {
        s0OnT ??= pointWithinSeg(t, s0, eps);
        if (s0OnT) {
          let hug = true;
          for (let k = 1; k < 8 && hug; k++) hug = pointWithinSeg(t, segAt(s, u * k / 8), eps);
          if (hug && leavesAwayFromEnds(s, t, s0, 0, u, eps, t0, t1)) return true;
        }
      }
      if (1 - u <= 0.25) {
        s1OnT ??= pointWithinSeg(t, s1, eps);
        if (s1OnT) {
          let hug = true;
          for (let k = 1; k < 8 && hug; k++) hug = pointWithinSeg(t, segAt(s, 1 + (u - 1) * k / 8), eps);
          if (hug && leavesAwayFromEnds(s, t, s1, 1, 1 - u, eps, t0, t1)) return true;
        }
      }
      return false;
    };
    const checkTouchTS = (v: number, m: XY): boolean => {
      const mx = m[0], my = m[1];
      if (hypotWithin(s0[0] - mx, s0[1] - my, eps) || hypotWithin(s1[0] - mx, s1[1] - my, eps)
        || hypotWithin(t0[0] - mx, t0[1] - my, eps) || hypotWithin(t1[0] - mx, t1[1] - my, eps)) return false;
      if (v <= 0.25) {
        t0OnS ??= pointWithinSeg(s, t0, eps);
        if (t0OnS) {
          let hug = true;
          for (let k = 1; k < 8 && hug; k++) hug = pointWithinSeg(s, segAt(t, v * k / 8), eps);
          if (hug && leavesAwayFromEnds(t, s, t0, 0, v, eps, s0, s1)) return true;
        }
      }
      if (1 - v <= 0.25) {
        t1OnS ??= pointWithinSeg(s, t1, eps);
        if (t1OnS) {
          let hug = true;
          for (let k = 1; k < 8 && hug; k++) hug = pointWithinSeg(s, segAt(t, 1 + (v - 1) * k / 8), eps);
          if (hug && leavesAwayFromEnds(t, s, t1, 1, 1 - v, eps, s0, s1)) return true;
        }
      }
      return false;
    };
    for (let i = 0; i < ns; i++) {
      const px = A[i][0], py = A[i][1], qx = A[i + 1][0], qy = A[i + 1][1];
      const d1x = qx - px, d1y = qy - py;
      const apx = Math.abs(d1x) * 0.26, apy = Math.abs(d1y) * 0.26;
      const aMinX = (px < qx ? px : qx) - apx, aMaxX = (px > qx ? px : qx) + apx;
      const aMinY = (py < qy ? py : qy) - apy, aMaxY = (py > qy ? py : qy) + apy;
      for (let j = 0; j < nt; j++) {
        if (aMaxX < bMinX[j] || bMaxX[j] < aMinX || aMaxY < bMinY[j] || bMaxY[j] < aMinY) continue;
        const rx = B[j][0], ry = B[j][1], d2x = B[j + 1][0] - rx, d2y = B[j + 1][1] - ry;
        const den = d1x * d2y - d1y * d2x;
        if (Math.abs(den) < 1e-300) continue;
        const ex = rx - px, ey = ry - py;
        const a = (ex * d2y - ey * d2x) / den, b = (ex * d1y - ey * d1x) / den;
        if (a < -0.25 || a > 1.25 || b < -0.25 || b > 1.25) {
          // When one curve's chords are much longer than the other's (e.g. a full-turn quartic
          // against a short trimmed boundary edge), the longer chord's sagitta can push the linear
          // chord intersection past [-0.25, 1.25] in the shorter chord's parameter units (#5032).
          // Accept if the overshoot in actual 2D distance stays within 25% of the longer chord.
          const aOut = a < 0 ? -a : a > 1 ? a - 1 : 0;
          const bOut = b < 0 ? -b : b > 1 ? b - 1 : 0;
          const lenA2 = d1x * d1x + d1y * d1y;
          const lenB2 = d2x * d2x + d2y * d2y;
          const maxLen2 = lenA2 > lenB2 ? lenA2 : lenB2;
          if (aOut * aOut * lenA2 > 0.0625 * maxLen2 || bOut * bOut * lenB2 > 0.0625 * maxLen2) continue;
        }
        let u = (i + Math.min(1, Math.max(0, a))) / ns, v = (j + Math.min(1, Math.max(0, b))) / nt;
        const fromEnd = u === 1 || v === 1;
        for (let it = 0; it < 30; it++) {
          let px0: number, py0: number, qx0: number, qy0: number, j00: number, j10: number, j01: number, j11: number;
          if (sNurbs) {
            const dS = evaluateNurbs2D1(sNurbs, sT0 + dtS * u);
            px0 = dS.point[0]; py0 = dS.point[1]; j00 = dS.derivative[0] * dtS; j10 = dS.derivative[1] * dtS;
          } else {
            segAtInto(s, u, _isP);
            px0 = _isP[0]; py0 = _isP[1];
            const h = 1e-7, hu = Math.min(1, u + h) - u || -h;
            segAtInto(s, u + hu, _isPu);
            j00 = (_isPu[0] - px0) / hu; j10 = (_isPu[1] - py0) / hu;
          }
          if (tNurbs) {
            const dT = evaluateNurbs2D1(tNurbs, tT0 + dtT * v);
            qx0 = dT.point[0]; qy0 = dT.point[1]; j01 = -dT.derivative[0] * dtT; j11 = -dT.derivative[1] * dtT;
          } else {
            segAtInto(t, v, _isQ);
            qx0 = _isQ[0]; qy0 = _isQ[1];
            const h = 1e-7, hv = Math.min(1, v + h) - v || -h;
            segAtInto(t, v + hv, _isQv);
            j01 = -(_isQv[0] - qx0) / hv; j11 = -(_isQv[1] - qy0) / hv;
          }
          const fx = px0 - qx0, fy = py0 - qy0;
          // (Started at an end that already meets the other segment, it stays there: the end is the point.)
          if (it === 0 && (u === 1 || v === 1) && hypotWithin(fx, fy, eps)) break;
          const det = j00 * j11 - j01 * j10;
          if (Math.abs(det) < 1e-300) break;
          const du = (fx * j11 - fy * j01) / det, dv = (j00 * fy - j10 * fx) / det;
          // (Held where it is by the clamp — the step points past an end — it would only repeat itself: done.)
          const nu = Math.min(1, Math.max(0, u - du)), nv = Math.min(1, Math.max(0, v - dv)), held = nu === u && nv === v;
          u = nu; v = nv;
          if (held || (Math.abs(du) < 1e-15 && Math.abs(dv) < 1e-15)) break;
        }
        segAtInto(s, u, _isP); segAtInto(t, v, _isQ);
        // (Found from an end — searched on from it since D259 — a point counts only where the two cross: a near-tangent
        // touch beside an end, as a fillet's section along its wall, was a point the search from there never reached.)
        if (fromEnd && u !== 1 && v !== 1 && !crossesAt(s, t, u, v, eps)) continue;
        if (hypotWithin(_isP[0] - _isQ[0], _isP[1] - _isQ[1], eps)) {
          const m: XY = [(_isP[0] + _isQ[0]) / 2, (_isP[1] + _isQ[1]) / 2];
          let dup = false;
          for (let oi = 0; oi < out.length; oi++) { if (hypotWithin(out[oi][0] - m[0], out[oi][1] - m[1], eps)) { dup = true; break; } }
          if (!dup) for (let ri = 0; ri < rejected.length; ri++) { if (hypotWithin(rejected[ri][0] - m[0], rejected[ri][1] - m[1], eps)) { dup = true; break; } }
          if (!dup) {
            if (checkTouchST(u, m) || checkTouchTS(v, m)) rejected.push(m);
            else if (pointWithinSeg(s, m, eps) && pointWithinSeg(t, m, eps)) out.push(m);
          }
        }
      }
    }
    pushIntersectionEnds(s, t, eps, out); return overlapEnds(s, t, out, eps);
  }
  if (s.kind === 'line' && t.kind === 'line') {
    const d1x = s.b[0] - s.a[0], d1y = s.b[1] - s.a[1], d2x = t.b[0] - t.a[0], d2y = t.b[1] - t.a[1], den = d1x * d2y - d1y * d2x;
    const len = Math.hypot(d1x, d1y) * Math.hypot(d2x, d2y);
    if (Math.abs(den) <= 1e-12 * len) { pushIntersectionEnds(s, t, eps, out); return out; } // parallel (and possibly overlapping)
    const wx = t.a[0] - s.a[0], wy = t.a[1] - s.a[1], u = (wx * d2y - wy * d2x) / den;
    const ix = s.a[0] + d1x * u, iy = s.a[1] + d1y * u;
    if (pointWithinSegXY(s, ix, iy, eps) && pointWithinSegXY(t, ix, iy, eps)) out.push([ix, iy]);
    pushIntersectionEnds(s, t, eps, out); return out;
  }
  if (s.kind === 'arc' && t.kind === 'arc') {
    const dx = t.c[0] - s.c[0], dy = t.c[1] - s.c[1], d = Math.hypot(dx, dy);
    if (d <= eps) { pushIntersectionEnds(s, t, eps, out); return out; } // concentric: overlap only if same radius; ends cover touching
    const a = (s.r * s.r - t.r * t.r + d * d) / (2 * d), h2 = s.r * s.r - a * a, band = 2 * eps * Math.min(s.r, t.r);
    if (h2 < -band) { pushIntersectionEnds(s, t, eps, out); return out; }
    // (Inside the tangency band the circles meet at one touching point — unless they truly overlap by half eps or more
    // with their two crossings more than eps apart: a lens at least eps/2 thick but thinner than 2 eps (#30866). The
    // surfaces the circles come from cross there along two curves, so the arrangement splits at both and leaves the
    // zero-area lens to be dropped; collapsed to one point, the circles shared no vertex (the point merged into either
    // end within eps of it, the ends themselves more than eps apart) and their nesting was decided by a point off by the
    // lens — a disc kept whole, or the wrong one. A tangency built to rounding, a far thinner lens, stays one point.)
    const lens = Math.min(Math.abs(s.r + t.r - d), Math.abs(d - Math.abs(s.r - t.r)));
    const h = h2 > band || (h2 > 0 && 4 * h2 > eps * eps && 2 * lens >= eps) ? Math.sqrt(h2) : 0, mx = s.c[0] + a * dx / d, my = s.c[1] + a * dy / d;
    const x1 = mx + h * dy / d, y1 = my - h * dx / d;
    if (pointWithinSegXY(s, x1, y1, eps) && pointWithinSegXY(t, x1, y1, eps)) out.push([x1, y1]);
    if (h > 0) {
      const x2 = mx - h * dy / d, y2 = my + h * dx / d;
      if (pointWithinSegXY(s, x2, y2, eps) && pointWithinSegXY(t, x2, y2, eps)) out.push([x2, y2]);
    }
    pushIntersectionEnds(s, t, eps, out); return out;
  }
  const line = (s.kind === 'line' ? s : t) as Extract<CurveSegment2, { kind: 'line' }>, arc = (s.kind === 'arc' ? s : t) as Extract<CurveSegment2, { kind: 'arc' }>;
  const dx = line.b[0] - line.a[0], dy = line.b[1] - line.a[1], l = Math.hypot(dx, dy), ux = dx / l, uy = dy / l;
  const fx = line.a[0] - arc.c[0], fy = line.a[1] - arc.c[1], proj = fx * ux + fy * uy, dist2 = fx * fx + fy * fy - proj * proj, h2 = arc.r * arc.r - dist2;
  const band = 2 * eps * arc.r;
  if (h2 >= -band) {
    const h = h2 > band ? Math.sqrt(h2) : 0;
    if (h > 0) {
      const k1 = -proj - h, x1 = line.a[0] + ux * k1, y1 = line.a[1] + uy * k1;
      if (pointWithinSegXY(s, x1, y1, eps) && pointWithinSegXY(t, x1, y1, eps)) out.push([x1, y1]);
      const k2 = -proj + h, x2 = line.a[0] + ux * k2, y2 = line.a[1] + uy * k2;
      if (pointWithinSegXY(s, x2, y2, eps) && pointWithinSegXY(t, x2, y2, eps)) out.push([x2, y2]);
    } else {
      const k0 = -proj, x0 = line.a[0] + ux * k0, y0 = line.a[1] + uy * k0;
      if (pointWithinSegXY(s, x0, y0, eps) && pointWithinSegXY(t, x0, y0, eps)) out.push([x0, y0]);
    }
  }
  pushIntersectionEnds(s, t, eps, out); return out;
}

/**
 * A segment's box into `out` (x0, y0, x1, y1): a line's ends, an arc's whole circle, a general curve's samples padded by its
 * longest chord (the box `surelyOff` tests against).
 */
export function boxInto(s: CurveSegment2, out: Float64Array): void {
  if (s.kind === 'line') { out[0] = Math.min(s.a[0], s.b[0]); out[1] = Math.min(s.a[1], s.b[1]); out[2] = Math.max(s.a[0], s.b[0]); out[3] = Math.max(s.a[1], s.b[1]); return; }
  if (s.kind === 'arc') { out[0] = s.c[0] - s.r; out[1] = s.c[1] - s.r; out[2] = s.c[0] + s.r; out[3] = s.c[1] + s.r; return; }
  if (s.nurbs) { const { lo, hi } = nurbsHullOf(s); out[0] = lo[0]; out[1] = lo[1]; out[2] = hi[0]; out[3] = hi[1]; return; }
  const { lo, hi } = samples(s); out[0] = lo[0]; out[1] = lo[1]; out[2] = hi[0]; out[3] = hi[1];
}
export const boxS = new Float64Array(4), boxT = new Float64Array(4);
/**
 * Whether two segments' boxes lie more than 4 eps apart, so that `intersectSegments(s, t, eps)` finds nothing: every point
 * it keeps lies within eps of both (and inside a general curve's box padded by eps). 4 eps rather than 2 leaves room for
 * the rounding of the nearest points it measures to. (K13, D242.)
 */
export function segmentsApart(s: CurveSegment2, t: CurveSegment2, eps: number): boolean {
  boxInto(s, boxS); boxInto(t, boxT);
  const m = 4 * eps;
  return boxT[0] - boxS[2] > m || boxS[0] - boxT[2] > m || boxT[1] - boxS[3] > m || boxS[1] - boxT[3] > m;
}

export type Piece = { seg: CurveSegment2; polygon: number };
// seg runs u → v. Pieces are added in input order, so a piece shared by both operands keeps the first one's tag.
export interface Edge { u: number; v: number; seg: CurveSegment2; c0: number; c1: number; extraCount: Map<number, number> | null }
export interface Half { from: number; to: number; edge: number; twin: number; next: number; face: number }

/**
 * Arcs over half a turn are split in two, so no piece starts and ends at one vertex. (Over by more than rounding, as
 * `simplify` keeps them: a half circle read back from a stitched edge came out one ulp past π after six Booleans and was
 * split at its top, an extra vertex on an edge no cut touched; rounded plate + bosses, D282.)
 */
export const halves = (s: CurveSegment2): CurveSegment2[] => {
  if (s.kind === 'arc' && Math.abs(s.sweep) > Math.PI + 1e-12) return [{ ...s, sweep: s.sweep / 2 }, { ...s, t0: s.t0 + s.sweep / 2, sweep: s.sweep / 2 }];
  // A closed parametric curve becomes two pieces.
  if (s.kind === 'curve') { const a = segStart(s), b = segEnd(s); if (Math.hypot(a[0] - b[0], a[1] - b[1]) <= 1e-9 * (1 + Math.abs(a[0]) + Math.abs(a[1]))) { const m = (s.t0 + s.t1) / 2; return [{ ...s, t1: m }, { ...s, t0: m }]; } }
  return [s];
};
/** The arrangement tolerance for a set of rings. */
export function curveTolerance(rings: readonly (readonly CurveSegment2[])[]): number {
  let scale = 0;
  for (const ring of rings) for (const s of ring) for (const q of s.kind === 'line' ? [s.a, s.b] : s.kind === 'curve' ? polyline(s, 8) : [[Math.abs(s.c[0]) + s.r, Math.abs(s.c[1]) + s.r] as XY]) scale = Math.max(scale, Math.abs(q[0]), Math.abs(q[1]));
  return linearToleranceMM(scale);
}

/** Whether a segment is a traced curve's (a general curve not marked exact). */
export const traced = (x: CurveSegment2) => x.kind === 'curve' && !(x as { exact?: boolean }).exact;
/**
 * A cut's end that meets nothing (one edge there) ends at the nearest vertex within 10 tolerances, or else at the nearest
 * point within 10 tolerances of another segment, which is split there; not a stub within 10 tolerances of its own edge's
 * other end, nor onto a vertex at that other end, nor, for a cut within 100 tolerances, onto a segment there (D251). Two
 * loose ends join within 100 tolerances, an exact cut's loose end a traced curve's segment within 100 (D255), and a traced
 * cut's end an exact segment within 20 (D261). Two cuts meeting where three surfaces meet are
 * each clipped against a different face's map of the same edge, and their ends, or an end and that edge, can land a few
 * tolerances apart: the face was then not divided. 10 tolerances is half the stitch's vertex merge radius, so no feature
 * the stitch keeps is joined away. (L4 fuzz 74, D237.)
 */
export interface LooseEndAuditPolicy {
  readonly mode: TolerancePolicyMode;
  readonly ledger?: ToleranceLedger;
}

function recordOrRefuseLooseEndJoin(
  audit: LooseEndAuditPolicy | undefined,
  entityKind: 'arrangement-vertex' | 'arrangement-edge',
  entityId: string,
  eps: number,
  gap: number,
  dRecord: string,
  fuzzCase: string,
  reason: string,
): void {
  if (!audit || gap <= eps) return;
  if (audit.mode === 'refuse') {
    throw kernelRefusal(
      'curved-arrangement',
      'TOLERANCE_GROWTH_REFUSED',
      `Curved arrangement: ${entityKind} ${entityId} loose-end gap ${gap} mm exceeds base eps ${eps} mm under refuse policy (${dRecord}: ${reason})`,
    );
  }
  if (audit.ledger) {
    audit.ledger.record({
      entityKind,
      entityId,
      previousTolMM: eps,
      newTolMM: gap,
      measuredGapMM: gap,
      multiplier: gap / eps,
      reason,
      dRecord,
      fuzzCase,
      predicate: 'joinLooseEnds',
    });
  }
}

export function joinLooseEnds(points: readonly XY[], edges: Edge[], eps: number, audit?: LooseEndAuditPolicy): void {
  const degree = new Int32Array(points.length);
  for (const e of edges) { degree[e.u]++; degree[e.v]++; }
  for (let v = 0; v < points.length; v++) {
    if (degree[v] !== 1) continue;
    let e = 0; while (edges[e].u !== v && edges[e].v !== v) e++;
    const other = edges[e].u === v ? edges[e].v : edges[e].u;
    // (A stub: a cut's tail a hair past a crossing it already has. Joined to the ring beside it, it made a sliver.)
    if (Math.hypot(points[other][0] - points[v][0], points[other][1] - points[v][1]) <= 10 * eps) continue;
    let best = -1, bd = 10 * eps;
    let joinRecord: { dRecord: string; fuzzCase: string; reason: string; gap: number } | null = null;
    for (let w = 0; w < points.length; w++) {
      if (w === v || w === other || degree[w] === 0) continue;
      const d = Math.hypot(points[w][0] - points[v][0], points[w][1] - points[v][1]);
      if (d <= bd) {
        bd = d; best = w;
        if (audit) joinRecord = { dRecord: 'D237', fuzzCase: 'L4 fuzz 20261023 #74/#170', reason: 'loose cut end joined to nearest arrangement vertex within 10*eps', gap: d };
      }
    }
    // (Two loose ends, each meeting nothing, join within 100 tolerances: the traced curves' own tolerance, within which the
    // stitch takes a ring's consecutive pieces to meet. A ruling clipped against a cylinder's traced trim ended 1e-4 short
    // of the ball's arc that goes on from there, and the box's face was not divided. L4 fuzz 20261025 #148, D255.)
    if (best < 0) for (let w = 0, d0 = 100 * eps; w < points.length; w++) {
      if (w === v || w === other || degree[w] !== 1) continue;
      const d = Math.hypot(points[w][0] - points[v][0], points[w][1] - points[v][1]);
      if (d <= d0) {
        d0 = d; best = w;
        if (audit) joinRecord = { dRecord: 'D255', fuzzCase: 'L4 fuzz 20261025 #148', reason: 'two degree-1 loose ends joined within 100*eps traced tolerance', gap: d };
      }
    }
    if (best >= 0) {
      if (joinRecord) recordOrRefuseLooseEndJoin(audit, 'arrangement-vertex', `v${v}->v${best}`, eps, joinRecord.gap, joinRecord.dRecord, joinRecord.fuzzCase, joinRecord.reason);
      if (edges[e].u === v) edges[e].u = best; else edges[e].v = best; degree[v] = 0; degree[best]++; continue;
    }
    const p = points[v];
    // (A segment at the other end is left out only for a short cut, its other end within 100 tolerances: a long cut whose
    // two ends both stop short of one segment — a ball's circle ending a tolerance short of its patch's seam at both
    // crossings, the first end's join splitting the seam there — ends on it at both. L4 fuzz 20261025 #170, D251.)
    const short = Math.hypot(points[other][0] - p[0], points[other][1] - p[1]) <= 100 * eps;
    // (An exact cut's loose end onto a traced curve's segment within 100 tolerances, the traced curve's own tolerance: a
    // ball's arc ending where a cylinder's traced trim lies 1e-4 off it left the ball's face undivided. L4 fuzz 20261025
    // #148, D255. A traced cut's end onto an exact segment within 20, the stitch's vertex merge radius: two balls' traced
    // circle ended 10.1 tolerances short of a ball's seam, 20261025 #170, D261; joined at 100, 20261026 #76's end (99.75
    // off) left an edge 1.2e-5 off its face. Traced onto traced keeps 10: joined so, a short traced cut 43 tolerances from
    // a traced trim made an edge used three times, 20261024 #55.)
    const tracedEnd = traced(edges[e].seg);
    let split = -1, at = 0, sd = 10 * eps, splitTracedSeg = false;
    for (let f = 0; f < edges.length; f++) {
      const g = edges[f], tracedSeg = traced(g.seg), reach = (tracedEnd ? (tracedSeg ? 10 : 20) : (tracedSeg ? 100 : 10)) * eps;
      if (f === e || g.u === v || g.v === v || (short && (g.u === other || g.v === other)) || surelyOff(g.seg, p, Math.max(sd, reach))) continue;
      const d = segDistance(g.seg, p); if (d > reach || (split >= 0 && d > sd)) continue;
      const u = paramOf(g.seg, p); if (u > 0 && u < 1) { sd = d; split = f; at = u; splitTracedSeg = tracedSeg; }
    }
    if (split < 0) continue;
    if (audit) {
      const dRecord = tracedEnd ? (splitTracedSeg ? 'D237' : 'D261') : (splitTracedSeg ? 'D255' : 'D237');
      const fuzzCase = dRecord === 'D261' ? 'L4 fuzz 20261025 #170' : dRecord === 'D255' ? 'L4 fuzz 20261025 #148' : 'L4 fuzz 20261023 #74';
      const reason = dRecord === 'D261'
        ? 'traced cut loose end split exact segment within 20*eps vertex merge radius'
        : dRecord === 'D255'
          ? 'exact cut loose end split traced segment within 100*eps traced tolerance'
          : 'loose cut end split target segment within 10*eps tolerance';
      recordOrRefuseLooseEndJoin(audit, 'arrangement-edge', `v${v}->e${split}`, eps, sd, dRecord, fuzzCase, reason);
    }
    const g = edges[split];
    edges.push({ u: v, v: g.v, seg: segPart(g.seg, at, 1, p, points[g.v]), c0: g.c0, c1: g.c1, extraCount: g.extraCount ? new Map(g.extraCount) : null });
    g.seg = segPart(g.seg, 0, at, points[g.u], p); g.v = v; degree[v] += 2;
  }
}

/**
 * Two half-edges leaving one vertex along one tangent (to 1e-4): ordered by their chords to the points a quarter of the
 * shorter one's length out along each — they do not cross before their next vertices (a crossing is a vertex), so the
 * chords keep their order; a curve touching a line to second order (a G2 fillet's section at a planar face, R10.5b)
 * agrees with it in angle and curvature both. Where the chords also agree (a copy), by angle + κδ/2.
 */
export function tangentOrder(a: CurveSegment2, b: CurveSegment2, relA: number, relB: number, from: number, d: number, ka: number, kb: number, delta: number): number {
  const L = 0.25 * Math.min(segLength(a), segLength(b)), p0 = segAt(a, 0), pa = pointAlong(a, L), pb = pointAlong(b, L);
  const ang = (q: XY) => ((Math.atan2(q[1] - p0[1], q[0] - p0[0]) - from) % TWO_PI + TWO_PI) % TWO_PI;
  // (The chords' angles read about the same origin as the tangents: near ±π a chord off by rounding would wrap.)
  const fix = (x: number, ref: number) => x - ref > Math.PI ? x - TWO_PI : ref - x > Math.PI ? x + TWO_PI : x;
  const c = fix(ang(pa), relA) - fix(ang(pb), relB);
  if (Math.abs(c) > 1e-12) return c;
  const k = d + (ka - kb) * delta / 2;
  return Math.abs(k) > 1e-15 ? k : ka - kb;
}
/** A segment's length by 64 chords. */
function segLength(g: CurveSegment2): number { let l = 0, p = segAt(g, 0); for (let i = 1; i <= 64; i++) { const q = segAt(g, i / 64); l += Math.hypot(q[0] - p[0], q[1] - p[1]); p = q; } return l; }
/** The point L along a segment from its start (by 64 chords, linearly between them). */
function pointAlong(g: CurveSegment2, L: number): XY {
  let acc = 0, p = segAt(g, 0);
  for (let i = 1; i <= 64; i++) { const q = segAt(g, i / 64), d = Math.hypot(q[0] - p[0], q[1] - p[1]); if (acc + d >= L && d > 0) { const t = (L - acc) / d; return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; } acc += d; p = q; }
  return p;
}
