// Rolling-ball corner & cliff numerical solvers and geometric helpers (R10.3a / R10.4b).
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, dotSub, clamp, dir3, reject3 } from '../core/vec3.js';
import type { Curve, Point, XY } from '../types.js';
import {
  clampU, clampV, invertOn, norm, normalOn, offsetPoint, pointOn,
  type Sheet, type Station,
} from './rolling-ball-sheet.js';
import { solveDense } from './rolling-ball-loft.js';
import { cachedCurve, curveTangent, type Face, type Side } from './rolling-ball-chain.js';

// ---- the ball rolling round an edge (R10.3a, D92) -------------------------------------------------------------------
/** Each corner ring's stations, before the loft (tests: unset in use). */
export let cornerTrace: ((x: { sols: readonly Station[]; cuts: readonly number[]; spans: readonly unknown[]; breaks: readonly unknown[] }) => void) | null = null;
export function setCornerTrace(f: typeof cornerTrace): void { cornerTrace = f; }
/** 0 at 0, 1 at 1, flat at both (C¹): 3x² − 2x³. */
export function smooth(x: number): number { const y = clamp(x, 0, 1); return y * y * (3 - 2 * y); }
/** The unit part of x square to the unit e. */
export function across(x: Point, e: Point): Point { return unit(reject3(x, e)); }
/** From a to b (unit, square to the edge) by the fraction θ of the angle between them, the short way round (or via `mid` for a 180° antipodal cusp). */
export function slerpUnit(a: Point, b: Point, theta: number, mid?: Point): Point {
  const c = clamp(dot(a, b), -1, 1);
  if (c <= -1 + 1e-9 && mid) {
    return unit(addScaled(scale(a, Math.cos(theta * Math.PI)), mid, Math.sin(theta * Math.PI)));
  }
  const om = Math.acos(c);
  if (!(om > 1e-12)) return a;
  return unit(addScaled(scale(a, Math.sin((1 - theta) * om)), b, Math.sin(theta * om)));
}
/** F(q) for q = (u, v, t): the ball on S (its centre c) r from the edge C(t), the foot square to C there, at the angle θ round it. */
export function cornerResidual(S: Sheet, sigma: number, r: number, C: Curve, n1: Point, n2: Point, theta: number, q: readonly number[], mid?: Point): number[] {
  const c = offsetPoint(S, sigma, r, q[0], q[1]), { ev, t0, t1 } = cachedCurve(C), t = Math.min(t1, Math.max(t0, q[2]));
  const e = unit(curveTangent(C, t)), d = sub(c, ev(t)), m = slerpUnit(across(scale(n1, sigma), e), across(scale(n2, sigma), e), theta, mid ? across(mid, e) : undefined);
  return [dot(d, e), len(d) - r, dot(d, cross(e, m))];
}
/** The faces' outward normals at a point of the edge between them. */
export function edgeNormals(before: Sheet, next: Sheet, p: Point, hints: [XY | undefined, XY | undefined]): { n1: Point; n2: Point; hints: [XY, XY] } {
  const q1 = invertOn(before, p, hints[0]), q2 = invertOn(next, p, hints[1]);
  return { n1: normalOn(before, ...q1), n2: normalOn(next, ...q2), hints: [q1, q2] };
}
/**
 * The ball of radius r touching S and the edge C between the faces `before` and `next`, its foot's direction from the
 * edge the fraction θ of the way from the first face's normal to the second's (σ as for the ball): Newton in (u, v, t)
 * with the faces' normals at the foot held, then updated, until the foot settles. Null when it does not converge, or
 * the ball lies on the wrong side of the edge.
 */
export const ZERO_JACOBIAN_ROW = () => [0, 0, 0];
export function solveCorner(S: Sheet, sigma: number, r: number, C: Curve, before: Sheet, next: Sheet, theta: number, seedS: XY, seedT: number, size: number, mid?: Point): { c: Point; pS: Point; uvS: XY; nS: Point; foot: Point; t: number; m: Point } | null {
  const { ev, t0, t1 } = cachedCurve(C), clampT = (t: number) => Math.min(t1, Math.max(t0, t)), tol = 1e-12 * size;
  let q = [clampU(S, seedS[0]), clampV(S, seedS[1]), clampT(seedT)], frame = edgeNormals(before, next, ev(q[2]), [undefined, undefined]);
  const hs = [10 * S.hu, 10 * S.hv, 1e-7 * (t1 - t0)];
  for (let outer = 0; outer < 4; outer++) {
    let f = cornerResidual(S, sigma, r, C, frame.n1, frame.n2, theta, q, mid);
    for (let it = 0; it < 40 && norm(f) > tol; it++) {
      const J = [ZERO_JACOBIAN_ROW(), ZERO_JACOBIAN_ROW(), ZERO_JACOBIAN_ROW()];
      for (let k = 0; k < 3; k++) {
        const qp = [k === 0 ? q[0] + hs[0] : q[0], k === 1 ? q[1] + hs[1] : q[1], k === 2 ? q[2] + hs[2] : q[2]], qm = [k === 0 ? q[0] - hs[0] : q[0], k === 1 ? q[1] - hs[1] : q[1], k === 2 ? q[2] - hs[2] : q[2]];
        qp[0] = clampU(S, qp[0]); qp[1] = clampV(S, qp[1]); qp[2] = clampT(qp[2]); qm[0] = clampU(S, qm[0]); qm[1] = clampV(S, qm[1]); qm[2] = clampT(qm[2]);
        const fp = cornerResidual(S, sigma, r, C, frame.n1, frame.n2, theta, qp, mid), fm = cornerResidual(S, sigma, r, C, frame.n1, frame.n2, theta, qm, mid);
        for (let i = 0; i < 3; i++) J[i][k] = (fp[i] - fm[i]) / (qp[k] - qm[k]);
      }
      let step: number[];
      try { const x = solveDense(J, [[-f[0]], [-f[1]], [-f[2]]]); step = [x[0][0], x[1][0], x[2][0]]; } catch { return null; }
      if (!step.every(Number.isFinite)) return null;
      let lambda = 1, nextQ = q, fn = f;
      for (let k = 0; k < 20; k++) {
        nextQ = [clampU(S, q[0] + lambda * step[0]), clampV(S, q[1] + lambda * step[1]), clampT(q[2] + lambda * step[2])];
        fn = cornerResidual(S, sigma, r, C, frame.n1, frame.n2, theta, nextQ, mid);
        if (norm(fn) < norm(f)) break;
        lambda /= 2;
      }
      if (!(norm(fn) < norm(f))) break;
      q = nextQ; f = fn;
    }
    if (!(norm(f) <= 1e-9 * size)) return null;
    const moved = edgeNormals(before, next, ev(q[2]), frame.hints), settled = dist(moved.n1, frame.n1) + dist(moved.n2, frame.n2) <= 1e-13;
    frame = moved;
    if (settled) break;
  }
  const uvS: XY = [q[0], q[1]], pS = pointOn(S, ...uvS), nS = normalOn(S, ...uvS), c = addScaled(pS, nS, sigma * r), foot = ev(q[2]);
  const e = unit(curveTangent(C, q[2])), m = slerpUnit(across(scale(frame.n1, sigma), e), across(scale(frame.n2, sigma), e), theta, mid ? across(mid, e) : undefined);
  if (!(dotSub(c, foot, m) > 0) || Math.abs(dist(c, foot) - r) > 1e-9 * size) return null;
  return { c, pS, uvS, nS, foot, t: q[2], m };
}
/** F(q) for q = (u, v, t): the ball on S (its centre c) r from the edge C(t), the foot square to C there, its centre in the station's plane. */
export function cliffResidual(S: Sheet, sigma: number, r: number, C: Curve, X: Point, tn: Point, q: readonly number[]): number[] {
  const c = offsetPoint(S, sigma, r, q[0], q[1]), { ev, t0, t1 } = cachedCurve(C), t = Math.min(t1, Math.max(t0, q[2]));
  const e = unit(curveTangent(C, t)), d = sub(c, ev(t));
  return [dot(d, e), len(d) - r, dotSub(c, X, tn)];
}
/**
 * The ball of radius r touching S and the edge C — rolling on along that edge where the face beside it ends (a cliff
 * edge, R10.4b, D96) — its centre in the plane through X square to tn: Newton in (u, v, t). Null when it does not
 * converge; `m` the unit way from the foot to the centre.
 */
export function solveCliff(S: Sheet, sigma: number, r: number, C: Curve, X: Point, tn: Point, seedS: XY, seedT: number, size: number): { c: Point; pS: Point; uvS: XY; nS: Point; foot: Point; t: number; m: Point } | null {
  const { ev, t0, t1 } = cachedCurve(C), clampT = (t: number) => Math.min(t1, Math.max(t0, t)), tol = 1e-12 * size, hs = [10 * S.hu, 10 * S.hv, 1e-7 * (t1 - t0)];
  let q = [clampU(S, seedS[0]), clampV(S, seedS[1]), clampT(seedT)], f = cliffResidual(S, sigma, r, C, X, tn, q);
  for (let it = 0; it < 40 && norm(f) > tol; it++) {
    const J = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let k = 0; k < 3; k++) {
      const qp = [k === 0 ? q[0] + hs[0] : q[0], k === 1 ? q[1] + hs[1] : q[1], k === 2 ? q[2] + hs[2] : q[2]], qm = [k === 0 ? q[0] - hs[0] : q[0], k === 1 ? q[1] - hs[1] : q[1], k === 2 ? q[2] - hs[2] : q[2]];
      qp[0] = clampU(S, qp[0]); qp[1] = clampV(S, qp[1]); qp[2] = clampT(qp[2]); qm[0] = clampU(S, qm[0]); qm[1] = clampV(S, qm[1]); qm[2] = clampT(qm[2]);
      const fp = cliffResidual(S, sigma, r, C, X, tn, qp), fm = cliffResidual(S, sigma, r, C, X, tn, qm);
      for (let i = 0; i < 3; i++) J[i][k] = (fp[i] - fm[i]) / (qp[k] - qm[k]);
    }
    let step: number[];
    try { const x = solveDense(J, [[-f[0]], [-f[1]], [-f[2]]]); step = [x[0][0], x[1][0], x[2][0]]; } catch { return null; }
    if (!step.every(Number.isFinite)) return null;
    let lambda = 1, nextQ = q, fn = f;
    for (let k = 0; k < 20; k++) {
      nextQ = [clampU(S, q[0] + lambda * step[0]), clampV(S, q[1] + lambda * step[1]), clampT(q[2] + lambda * step[2])];
      fn = cliffResidual(S, sigma, r, C, X, tn, nextQ);
      if (norm(fn) < norm(f)) break;
      lambda /= 2;
    }
    if (!(norm(fn) < norm(f))) break;
    q = nextQ; f = fn;
  }
  if (!(norm(f) <= 1e-9 * size)) return null;
  const uvS: XY = [q[0], q[1]], pS = pointOn(S, ...uvS), nS = normalOn(S, ...uvS), c = addScaled(pS, nS, sigma * r), foot = ev(q[2]);
  return { c, pS, uvS, nS, foot, t: q[2], m: dir3(c, foot) };
}
/** Whether a ball's way from its foot on an edge (`m`) lies within the wedge outside the edge's two faces (normals n1, n2, σ as for the ball), off both. */
export function withinWedge(m: Point, n1: Point, n2: Point, sigma: number, slack = 1e-9): boolean {
  const a = scale(n1, sigma), b = scale(n2, sigma), w = Math.acos(clamp(dot(a, b), -1, 1));
  const ta = Math.acos(clamp(dot(m, a), -1, 1)), tb = Math.acos(clamp(dot(m, b), -1, 1));
  return ta < w - slack && tb < w - slack && Math.abs(ta + tb - w) < 1e-6;
}
/** A corner ball as a station: its contacts on sides A and B (the foot standing for the edge's side, its normal from the foot to the centre). */
export function cornerStation(b: NonNullable<ReturnType<typeof solveCorner>>, side: 'A' | 'B', sigma: number, r: number, X: Point, t: Point): Station {
  const nE = scale(sub(b.c, b.foot), 1 / (sigma * r)), uvE: XY = [b.t, 0];
  return side === 'B' ? { X, t, c: b.c, pA: b.pS, pB: b.foot, uvA: b.uvS, uvB: uvE, nA: b.nS, nB: nE } : { X, t, c: b.c, pA: b.foot, pB: b.pS, uvA: uvE, uvB: b.uvS, nA: nE, nB: b.nS };
}
/**
 * The chain's point and tangent at x within [lo, hi] (between the corners about it: a corner is not smoothed over),
 * central, second-order one-sided within a step of lo or hi.
 */
export function spanAt(P: (x: number) => Point, h: number, x: number, lo: number, hi: number): { X: Point; t: Point } {
  if (x < lo) {
    const X0 = P(lo), t0 = unit(addScaled(addScaled(scale(X0, -3), P(lo + h), 4), P(lo + 2 * h), -1));
    return { X: addScaled(X0, t0, x - lo), t: t0 };
  }
  if (x > hi) {
    const X1 = P(hi), t1 = unit(add(addScaled(scale(X1, 3), P(hi - h), -4), P(hi - 2 * h)));
    return { X: addScaled(X1, t1, x - hi), t: t1 };
  }
  const X = P(x);
  if (x - h < lo) return { X, t: unit(addScaled(addScaled(scale(X, -3), P(x + h), 4), P(x + 2 * h), -1)) };
  if (x + h > hi) return { X, t: unit(add(addScaled(scale(X, 3), P(x - h), -4), P(x - 2 * h))) };
  return { X, t: dir3(P(x + h), P(x - h)) };
}
/** The x in [lo, hi] where (c − X(x))·t(x) changes sign (bisection), the span's tangents one-sided within [lo, hi]. */
export function planeThrough(P: (x: number) => Point, h: number, c: Point, lo: number, hi: number, spanLo: number, spanHi: number): number {
  const f = (x: number) => { const { X, t } = spanAt(P, h, x, spanLo, spanHi); return dotSub(c, X, t); };
  let a = lo, b = hi, fa = f(a);
  for (let k = 0; k < 80; k++) { const m = (a + b) / 2, fm = f(m); if ((fm > 0) === (fa > 0)) { a = m; fa = fm; } else b = m; }
  return (a + b) / 2;
}
/** A cliff (R10.4b, D96): where a face of a side ends at a sharp edge, the ball rolls on touching the other side's face and that edge. */
export interface Cliff { readonly side: 'A' | 'B'; readonly S: Side; readonly edge: Curve; readonly F: Sheet; readonly F2: Sheet; readonly F2face: Face }
export type CliffBall = NonNullable<ReturnType<typeof solveCliff>>;
export type Span = { kind: 'edge'; x0: number; x1: number; lo: number; hi: number; rho: number; length: number; extra?: Face[] } | { kind: 'corner'; k: number; rho: number; length: number }
  | { kind: 'cliff'; x0: number; x1: number; lo: number; hi: number; rho: number; length: number; c: Cliff; first: CliffBall; last: CliffBall };
