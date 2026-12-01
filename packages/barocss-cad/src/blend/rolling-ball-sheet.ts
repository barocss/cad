import { surfaceDomain, surfaceEvaluator } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { Point, Surface } from '../types.js';

type XY = [number, number];
/** A face's surface, ready to evaluate: clamped to its domain, its outward side `sense`. */
/** `pu`, `pv`: the surface closes on itself that way (a full turn): there the parameter wraps round its seam. */
export interface Sheet { readonly S: Surface; readonly at: (u: number, v: number) => Point; readonly u0: number; readonly u1: number; readonly v0: number; readonly v1: number; readonly sense: number; readonly hu: number; readonly hv: number; readonly pu: boolean; readonly pv: boolean; /** Original proven carrier normal, when supplied by the narrow quarter-Sweep path. */ readonly normalAt?: (point: Point) => Point | undefined }
export function sheetOf(S: Surface, sense: 'forward' | 'reversed'): Sheet {
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(S), P = S.controlPoints, W = S.weights;
  let size = 1; for (const row of P) for (const q of row) for (const x of q) size = Math.max(size, Math.abs(x));
  const same = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= 1e-9 * size;
  const pu = P[0].every((q, j) => same(q, P[P.length - 1][j]) && W[0][j] === W[P.length - 1][j]), pv = P.every((row, i) => same(row[0], row[row.length - 1]) && W[i][0] === W[i][row.length - 1]);
  const at = surfaceEvaluator(S), wrap = (x: number, a: number, b: number) => a + ((((x - a) % (b - a)) + (b - a)) % (b - a));
  return { S, at: pu || pv ? (u, v) => at(pu ? wrap(u, u0, u1) : u, pv ? wrap(v, v0, v1) : v) : at, u0, u1, v0, v1, sense: sense === 'forward' ? 1 : -1, hu: 1e-6 * (u1 - u0), hv: 1e-6 * (v1 - v0), pu, pv };
}
export const clampU = (s: Sheet, u: number) => s.pu ? u : Math.min(s.u1, Math.max(s.u0, u));
export const clampV = (s: Sheet, v: number) => s.pv ? v : Math.min(s.v1, Math.max(s.v0, v));
export function pointOn(s: Sheet, u: number, v: number): Point { return s.at(clampU(s, u), clampV(s, v)); }
/** ∂S/∂u at (u, v) (in the domain): central differences, second-order one-sided at its edges (none where it wraps). */
function partialU(s: Sheet, u: number, v: number): Point {
  const h = s.hu;
  if (!s.pu && u - h < s.u0) return scale(add(add(scale(s.at(u, v), -3), scale(s.at(u + h, v), 4)), scale(s.at(u + 2 * h, v), -1)), 1 / (2 * h));
  if (!s.pu && u + h > s.u1) return scale(add(add(scale(s.at(u, v), 3), scale(s.at(u - h, v), -4)), s.at(u - 2 * h, v)), 1 / (2 * h));
  return scale(sub(s.at(u + h, v), s.at(u - h, v)), 1 / (2 * h));
}
function partialV(s: Sheet, u: number, v: number): Point {
  const h = s.hv;
  if (!s.pv && v - h < s.v0) return scale(add(add(scale(s.at(u, v), -3), scale(s.at(u, v + h), 4)), scale(s.at(u, v + 2 * h), -1)), 1 / (2 * h));
  if (!s.pv && v + h > s.v1) return scale(add(add(scale(s.at(u, v), 3), scale(s.at(u, v - h), -4)), s.at(u, v - 2 * h)), 1 / (2 * h));
  return scale(sub(s.at(u, v + h), s.at(u, v - h)), 1 / (2 * h));
}
/** The outward unit normal. */
export function normalOn(s: Sheet, u: number, v: number): Point {
  const uu = clampU(s, u), vv = clampV(s, v), own = s.normalAt?.(pointOn(s, uu, vv));
  if (own) return own;
  return scale(unit(cross(partialU(s, uu, vv), partialV(s, uu, vv))), s.sense);
}
/** (u, v) of the surface point nearest x: from `hint`, else the nearest of a 24 × 24 grid; Gauss–Newton. */
export function invertOn(s: Sheet, x: Point, hint?: XY): XY {
  let u = clampU(s, hint?.[0] ?? 0), v = clampV(s, hint?.[1] ?? 0);
  if (!hint) {
    let best = Infinity;
    for (let i = 0; i <= 24; i++) for (let j = 0; j <= 24; j++) {
      const uu = s.u0 + (s.u1 - s.u0) * i / 24, vv = s.v0 + (s.v1 - s.v0) * j / 24, d = len(sub(s.at(uu, vv), x));
      if (d < best) { best = d; u = uu; v = vv; }
    }
  }
  for (let k = 0; k < 40; k++) {
    const p = pointOn(s, u, v), su = partialU(s, u, v), sv = partialV(s, u, v), e = sub(x, p);
    const g11 = dot(su, su), g12 = dot(su, sv), g22 = dot(sv, sv), r1 = dot(su, e), r2 = dot(sv, e), det = g11 * g22 - g12 * g12;
    if (!(Math.abs(det) > 0)) break;
    const du = (g22 * r1 - g12 * r2) / det, dv = (g11 * r2 - g12 * r1) / det;
    u = clampU(s, u + du); v = clampV(s, v + dv);
    if (Math.abs(du) <= 1e-15 * (s.u1 - s.u0 + 1) && Math.abs(dv) <= 1e-15 * (s.v1 - s.v0 + 1)) break;
  }
  return [u, v];
}

/** One rolling-ball station: the chain's point X and tangent t, the ball's centre and its contacts on A and B. */
export interface Station { readonly X: Point; readonly t: Point; readonly c: Point; readonly pA: Point; readonly pB: Point; readonly uvA: XY; readonly uvB: XY; readonly nA: Point; readonly nB: Point }
/** The ball's offset point from a face's (u, v): S + σ r n. */
export function offsetPoint(s: Sheet, sigma: number, r: number, u: number, v: number): Point { return add(pointOn(s, u, v), scale(normalOn(s, u, v), sigma * r)); }
/** F(q) for q = (uA, vA, uB, vB): the centres' difference and the station plane. */
function residual(A: Sheet, sA: number, B: Sheet, sB: number, r: number, X: Point, t: Point, q: readonly number[]): number[] {
  const ca = offsetPoint(A, sA, r, q[0], q[1]), cb = offsetPoint(B, sB, r, q[2], q[3]);
  return [ca[0] - cb[0], ca[1] - cb[1], ca[2] - cb[2], dot(sub(ca, X), t)];
}
const clampQ = (A: Sheet, B: Sheet, q: readonly number[]) => [clampU(A, q[0]), clampV(A, q[1]), clampU(B, q[2]), clampV(B, q[3])];
/** x with M x = b (4 × 4, partial pivoting), or null when singular. */
function solve4(M: number[][], b: number[]): number[] | null {
  const a = M.map((row, i) => row.concat(b[i]));
  for (let k = 0; k < 4; k++) {
    let p = k; for (let i = k + 1; i < 4; i++) if (Math.abs(a[i][k]) > Math.abs(a[p][k])) p = i;
    if (!(Math.abs(a[p][k]) > 1e-300)) return null;
    [a[k], a[p]] = [a[p], a[k]];
    for (let i = k + 1; i < 4; i++) { const f = a[i][k] / a[k][k]; for (let j = k; j < 5; j++) a[i][j] -= f * a[k][j]; }
  }
  const x = [0, 0, 0, 0];
  for (let i = 3; i >= 0; i--) { let s = a[i][4]; for (let j = i + 1; j < 4; j++) s -= a[i][j] * x[j]; x[i] = s / a[i][i]; }
  return x;
}
export const norm = (f: readonly number[]) => Math.hypot(...f);
/**
 * The ball of radius r touching A and B (σ = −1: inside the material, a convex edge; +1 outside, a concave one) whose
 * centre lies in the plane through X square to t, from the contacts' seeds; null when Newton does not converge.
 */
export function solveStation(A: Sheet, sA: number, B: Sheet, sB: number, r: number, X: Point, t: Point, seedA: XY, seedB: XY, size: number): Station | null {
  let q = clampQ(A, B, [seedA[0], seedA[1], seedB[0], seedB[1]]), f = residual(A, sA, B, sB, r, X, t, q);
  const hs = [10 * A.hu, 10 * A.hv, 10 * B.hu, 10 * B.hv], tol = 1e-12 * size;
  for (let it = 0; it < 40 && norm(f) > tol; it++) {
    const J = [new Array<number>(4).fill(0), new Array<number>(4).fill(0), new Array<number>(4).fill(0), new Array<number>(4).fill(0)];
    for (let k = 0; k < 4; k++) {
      // (Clamped to the domains: at an edge the difference is one-sided, over the step actually taken.)
      const qp = clampQ(A, B, [k === 0 ? q[0] + hs[0] : q[0], k === 1 ? q[1] + hs[1] : q[1], k === 2 ? q[2] + hs[2] : q[2], k === 3 ? q[3] + hs[3] : q[3]]);
      const qm = clampQ(A, B, [k === 0 ? q[0] - hs[0] : q[0], k === 1 ? q[1] - hs[1] : q[1], k === 2 ? q[2] - hs[2] : q[2], k === 3 ? q[3] - hs[3] : q[3]]);
      const fp = residual(A, sA, B, sB, r, X, t, qp), fm = residual(A, sA, B, sB, r, X, t, qm);
      for (let i = 0; i < 4; i++) J[i][k] = (fp[i] - fm[i]) / (qp[k] - qm[k]);
    }
    const step = solve4(J, [-f[0], -f[1], -f[2], -f[3]]);
    if (!step) return null;
    // Damped: halve the step until the residual falls.
    let lambda = 1, next = q, fn = f;
    for (let k = 0; k < 20; k++) {
      next = clampQ(A, B, [q[0] + lambda * step[0], q[1] + lambda * step[1], q[2] + lambda * step[2], q[3] + lambda * step[3]]);
      fn = residual(A, sA, B, sB, r, X, t, next);
      if (norm(fn) < norm(f)) break;
      lambda /= 2;
    }
    if (!(norm(fn) < norm(f))) break;
    q = next; f = fn;
  }
  if (!(norm(f) <= 1e-9 * size)) return null;
  const uvA: XY = [q[0], q[1]], uvB: XY = [q[2], q[3]], pA = pointOn(A, ...uvA), pB = pointOn(B, ...uvB), nA = normalOn(A, ...uvA), nB = normalOn(B, ...uvB);
  return { X, t, c: add(pA, scale(nA, sA * r)), pA, pB, uvA, uvB, nA, nB };
}

/** A station's section: its five corners (T1, T1 grown, the grown corner, T2 grown, T2) and the arc's middle pole and weight. */
export interface Section { readonly corners: Point[]; readonly mid: Point; readonly w: number; readonly c: Point; /** The fillet's inner poles, from T2 (corner 4) to T1 (corner 0), weights 1, when it is not a conic of `mid` and `w` (a G2 section, R10.5b). */ readonly poles?: readonly Point[] }
/**
 * The fillet's section shape (R10.5b, D103): the ball's arc (circular, the default); a conic between the same contacts,
 * tangent there to the faces, its shape ρ ∈ (0, 1) (weight ρ/(1 − ρ) at the faces' corner; 0.5 a parabola; a circle at
 * the arc's own ρ); or G2 — a quartic tangent to both faces with their normal curvature across the contact, its inner
 * poles a fraction `tension` of the way to the faces' corner.
 */
export type SectionShape = { readonly kind: 'circular' } | { readonly kind: 'conic'; readonly rho: number } | { readonly kind: 'g2'; readonly tension: number };
/** A station's shape terms: for G2, the faces' normal curvatures across the contacts (along the section, at T1 and T2). */
export type ShapeAt = { readonly kind: 'conic'; readonly w: number } | { readonly kind: 'g2'; readonly tension: number; readonly kA: number; readonly kB: number };
/**
 * The section of a station, grown g outside the corner (σ as for the ball: along −σ n at each contact, or along `growA`,
 * `growB` where given — beside a corner the ball rolls round, into the wedge there, R10.3a); null when it is degenerate.
 */
export function sectionOf(st: Station, sA: number, sB: number, r: number, g: number, growA?: Point, growB?: Point, shape?: ShapeAt): Section | null {
  const T1 = st.pA, T2 = st.pB, c = st.c, a = sub(T1, c), b = sub(T2, c), m = cross(a, b);
  if (!(len(m) > 1e-12 * r * r)) return null;
  const mz = unit(m), T1o = growA ? add(T1, scale(growA, g)) : sub(T1, scale(st.nA, sA * g)), T2o = growB ? add(T2, scale(growB, g)) : sub(T2, scale(st.nB, sB * g));
  // The faces' lines in the section, from the contacts towards the edge.
  let d1 = unit(cross(mz, st.nA)), d2 = unit(cross(mz, st.nB));
  if (dot(d1, sub(T2, T1)) < 0) d1 = scale(d1, -1);
  if (dot(d2, sub(T1, T2)) < 0) d2 = scale(d2, -1);
  // Their corner: T1o + s d1 = T2o + s' d2 (least squares in the plane).
  const w0 = sub(T1o, T2o), A11 = dot(d1, d1), A12 = -dot(d1, d2), A22 = dot(d2, d2), b1 = -dot(d1, w0), b2 = dot(d2, w0), det = A11 * A22 - A12 * A12;
  if (!(Math.abs(det) > 1e-9)) return null;
  const s1 = (b1 * A22 - A12 * b2) / det, O = add(T1o, scale(d1, s1));
  if (!(s1 > 0)) return null;
  const theta = Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b))))), w = Math.cos(theta / 2);
  // (Q, the faces' corner in the section: where their tangents at the contacts meet — every shape's tangent there.)
  const mid = add(c, scale(unit(add(a, b)), r / w));
  if (shape?.kind === 'conic') return { corners: [T1, T1o, O, T2o, T2], mid, w: shape.w, c };
  if (shape?.kind === 'g2') {
    // (P1, P3 on the tangents; P2 so that the quartic's curvature across each contact is the face's: (P2 − T)·n = 4/3 κ |P1 − T|².
    // P2 = T1 + x d1 + y nA in the section's plane, which holds both normals.)
    const P1 = add(T1, scale(sub(mid, T1), shape.tension)), P3 = add(T2, scale(sub(mid, T2), shape.tension));
    const nA = unit(a), nB = unit(b), e1 = sub(mid, T1), ex = unit(sub(e1, scale(nA, dot(e1, nA))));
    const y = 4 / 3 * shape.kA * dot(sub(P1, T1), sub(P1, T1)), bB = 4 / 3 * shape.kB * dot(sub(P3, T2), sub(P3, T2)), den = dot(nB, ex);
    if (!(Math.abs(den) > 1e-9)) return null;
    const x = (dot(nB, sub(T2, T1)) + bB - y * dot(nA, nB)) / den, P2 = add(T1, add(scale(ex, x), scale(nA, y)));
    return { corners: [T1, T1o, O, T2o, T2], mid, w, c, poles: [P3, P2, P1] };
  }
  return { corners: [T1, T1o, O, T2o, T2], mid, w, c };
}
/** A station's shape terms: a conic's weight, or G2's normal curvatures of the faces across its contacts. */
export function shapeAt(shape: Exclude<SectionShape, { kind: 'circular' }>, st: Station, A: Sheet, B: Sheet, r: number): ShapeAt {
  if (shape.kind === 'conic') return { kind: 'conic', w: shape.rho / (1 - shape.rho) };
  const a = sub(st.pA, st.c), b = sub(st.pB, st.c), w = Math.cos(Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b))))) / 2), Q = add(st.c, scale(unit(add(a, b)), r / w));
  const across = (T: Point, n: Point) => { const e = sub(Q, T); return unit(sub(e, scale(n, dot(e, n)))); };
  return { kind: 'g2', tension: shape.tension, kA: normalCurvature(A, st.uvA, unit(a), across(st.pA, unit(a))), kB: normalCurvature(B, st.uvB, unit(b), across(st.pB, unit(b))) };
}
/** The fillet's section curve at t (0 at T2, 1 at T1): the quartic of its poles, or the conic of mid and w. */
export function sectionAt(s: Section, t: number): Point {
  if (s.poles) { let pts: Point[] = [s.corners[4], ...s.poles, s.corners[0]]; while (pts.length > 1) { const prev = pts; pts = prev.slice(1).map((q, i) => add(scale(prev[i], 1 - t), scale(q, t))); } return pts[0]; }
  const b0 = (1 - t) * (1 - t), b1 = 2 * t * (1 - t) * s.w, b2 = t * t, d = b0 + b1 + b2;
  return scale(add(add(scale(s.corners[4], b0), scale(s.mid, b1)), scale(s.corners[0], b2)), 1 / d);
}
/**
 * The normal curvature of a sheet at (u, v) along the unit tangent d, against the unit normal n (positive where it
 * curves towards n): its second derivative along d by central differences.
 */
export function normalCurvature(S: Sheet, uv: XY, n: Point, d: Point): number {
  const hu = 1e-5 * (S.u1 - S.u0), hv = 1e-5 * (S.v1 - S.v0), p = pointOn(S, uv[0], uv[1]);
  const Su = scale(sub(pointOn(S, uv[0] + hu, uv[1]), pointOn(S, uv[0] - hu, uv[1])), 1 / (2 * hu)), Sv = scale(sub(pointOn(S, uv[0], uv[1] + hv), pointOn(S, uv[0], uv[1] - hv)), 1 / (2 * hv));
  // (d = α Su + β Sv, least squares; then the curve (u, v) + s (α, β) has unit speed at s = 0.)
  const E = dot(Su, Su), F = dot(Su, Sv), G = dot(Sv, Sv), du = dot(d, Su), dv = dot(d, Sv), det = E * G - F * F;
  if (!(Math.abs(det) > 1e-300)) return 0;
  // (Unit speed: s is arc length in mm; ±2e-3 mm, far above the rounding of the points' second difference.)
  const al = (G * du - F * dv) / det, be = (E * dv - F * du) / det, k = 2e-3, q = (s: number) => pointOn(S, uv[0] + al * s, uv[1] + be * s);
  return dot(scale(add(sub(q(k), scale(p, 2)), q(-k)), 1 / (k * k)), n);
}
