import { type Revolution } from '../nurbs/surfaces/surface-revolution.js';
import { BrepError, nurbsOf as surfaceOfFace, type BrepFace } from './brep-core.js';
import { facetPlane } from '../mesh/facet-patch.js';
import { circleOf, polesOf } from './brep-tessellate.js';
import type { CurveRegion2, CurveSegment2, XY } from './curved-arrangement.js';
import { evaluateSurface, surfaceDomain, surfaceEvaluator } from '../core/math.js';
import { linearToleranceMM } from '../numeric-policy.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';

export type P3 = Point;
export const TWO_PI = 2 * Math.PI;

export type Plane = { kind: 'plane'; o: P3; n: P3; e1: P3; e2: P3 };
/** Axis a (canonical sign), frame e1, e2 ⊥ a, U = s·r·θ with θ unwrapped about `ref`, V = height along a from c. */
export type Cylinder = { kind: 'cylinder'; mappedChord?: boolean; c: P3; a: P3; e1: P3; e2: P3; r: number; s: 1 | -1; ref: number };
// (ref is reassigned for a full-turn wall: its domain is centred opposite the seam.)
/**
 * Any other smooth surface patch: domain coordinates (ku·u, kv·v), scaled to arc length, with ku < 0 for
 * a reversed face so loops run counter-clockwise in the domain. Points map back by Newton projection.
 */
export type Nurbs = { kind: 'nurbs'; exactDomainMap?: boolean; S: Surface; rev?: Revolution | null; ev: (u: number, v: number) => P3; ku: number; kv: number; U: [number, number]; V: [number, number]; sense: 1 | -1;
  /** 25 × 25 samples of the patch (made on first use). */
  readonly grid: { p: XY; x: P3; pole?: boolean }[]; last: { p: XY }; size: number;
  /** The box of the control points: the patch lies inside it (positive weights). */
  hullMin: P3; hullMax: P3;
  /** Domain sides collapsed to a point: `along` is the free coordinate (0: x, 1: y), `at` the fixed one (scaled). */
  poles: { along: 0 | 1; at: number; point: P3 }[] };
export type Surf = Plane | Cylinder | Nurbs;

export interface FiniteContactRange { readonly ranges: readonly [number, number][]; readonly owners: readonly string[] }
export interface GFace {
  solid: 0 | 1; surf: Surf; region: CurveRegion2; out: 1 | -1; min: P3; max: P3; name?: string; cuts: CurveSegment2[];
  /** A clipped marched cut against a general patch of the other input. */
  tracedGeneralPair?: boolean;
  /** A clipped cut made against the other input by a supported sphere/cylinder surface pair. */
  sphereCylinderCut?: boolean;
  /** A refused march omitted after the native sphere/cone seam certificate. */
  isolatedSeam?: boolean;
  /** The source face's id. */
  id: string;
  /** Whole, natively bound cylinder joins inherited from an Exact Sweep, including their planar peers. */
  nativeRulings?: readonly Curve[];
  /** Original tool contact subranges enclosed on this finite, coefficient-bound stock wall. */
  finiteContacts?: ReadonlyMap<Curve, FiniteContactRange>;
  clippedContactOwners?: Set<string>;
}
/** A 3D curve piece: a segment, or an arc about c in the plane ⊥ n from u through `sweep` (≥ 0, CCW about n). */
export type Curve3 = { kind: 'line'; p: P3; q: P3 } | { kind: 'arc'; c: P3; n: P3; r: number; u: P3; sweep: number }
  /** A smooth curve on the parameter range t0 → t1 (either order). */
  | { kind: 'param'; at: (t: number) => P3; t0: number; t1: number; /** `at` is an exact curve (a line or arc's map onto a general face), not a fit. */ exact?: boolean; /** `at` is this input edge's curve (t its own parameter): its pieces stay it, exactly (D90). */ src?: Curve };
export const paramAt = (k: Extract<Curve3, { kind: 'param' }>, u: number) => k.at(k.t0 + (k.t1 - k.t0) * u);
export const arcAt = (k: Extract<Curve3, { kind: 'arc' }>, phi: number): P3 => add(k.c, add(scale(k.u, k.r * Math.cos(phi)), scale(cross(k.n, k.u), k.r * Math.sin(phi))));

export function nurbsOf(S: Surface, sense: 1 | -1): Nurbs {
  const { u: U, v: V } = surfaceDomain(S), at = surfaceEvaluator(S);
  let Lu = 0, Lv = 0; for (let i = 0; i < 8; i++) { const a = U[0] + (U[1] - U[0]) * (i + 0.5) / 8, b = V[0] + (V[1] - V[0]) * (i + 0.5) / 8; for (let k = 0; k < 8; k++) { Lu += len(sub(at(k === 7 ? U[1] : U[0] + (U[1] - U[0]) * (k + 1) / 8, b), at(U[0] + (U[1] - U[0]) * k / 8, b))) / 8; Lv += len(sub(at(a, k === 7 ? V[1] : V[0] + (V[1] - V[0]) * (k + 1) / 8), at(a, V[0] + (V[1] - V[0]) * k / 8))) / 8; } }
  const ku = sense * (Lu || 1) / (U[1] - U[0]), kv = (Lv || 1) / (V[1] - V[0]);
  const poles = polesOf(S).map(q => ({ along: q.along, at: q.along === 0 ? q.at * kv : q.at * ku, point: q.point as P3 }));
  const hullMin: P3 = [Infinity, Infinity, Infinity], hullMax: P3 = [-Infinity, -Infinity, -Infinity];
  for (const row of S.controlPoints) for (const q of row) for (let k = 0; k < 3; k++) { if (q[k] < hullMin[k]) hullMin[k] = q[k]; if (q[k] > hullMax[k]) hullMax[k] = q[k]; }
  let grid: { p: XY; x: P3; pole?: boolean }[] | null = null;
  return { kind: 'nurbs', S, ev: at, ku, kv, U: [U[0], U[1]], V: [V[0], V[1]], sense, last: { p: [(U[0] + U[1]) / 2, (V[0] + V[1]) / 2] }, size: Math.max(Lu, Lv), poles, hullMin, hullMax,
    get grid() { return grid ??= gridOf(at, U, V, poles, Math.max(Lu, Lv)); } };
}
/** 25 × 25 samples of a patch, those at a collapsed side marked (their free parameter is arbitrary). */
function gridOf(at: (u: number, v: number) => P3, U: readonly number[], V: readonly number[], poles: readonly { point: P3 }[], size: number): { p: XY; x: P3; pole?: boolean }[] {
  const grid: { p: XY; x: P3; pole?: boolean }[] = [];
  // (The last row at the domain's end itself: U0 + (U1 − U0)·24/24 can round past it.)
  for (let i = 0; i <= 24; i++) for (let j = 0; j <= 24; j++) { const a = i === 24 ? U[1] : U[0] + (U[1] - U[0]) * i / 24, b = j === 24 ? V[1] : V[0] + (V[1] - V[0]) * j / 24; grid.push({ p: [a, b], x: at(a, b) }); }
  for (const g of grid) g.pole = poles.some(o => len(sub(o.point, g.x)) <= 1e-12 * (size + 1));
  return grid;
}
/**
 * Surface parameters of the point of a NURBS patch nearest x. Newton from the last answer; a point it
 * puts on the surface is accepted at once (the parameters of a surface point are unique), anything
 * else is retried from the nearest grid point.
 */
export function nurbsParam(s: Nurbs, x: P3, hint?: { p: XY }): XY {
  const newton = (start: XY): XY => {
    let a = start[0], b = start[1];
    for (let it = 0; it < 30; it++) {
      const h = 1e-7, ia = a + h * (s.U[1] - s.U[0]) <= s.U[1] ? a + h * (s.U[1] - s.U[0]) : a - h * (s.U[1] - s.U[0]), ib = b + h * (s.V[1] - s.V[0]) <= s.V[1] ? b + h * (s.V[1] - s.V[0]) : b - h * (s.V[1] - s.V[0]);
      const q = s.ev(a, b), Su = scale(sub(s.ev(ia, b), q), 1 / (ia - a)), Sv = scale(sub(s.ev(a, ib), q), 1 / (ib - b)), r = sub(x, q);
      const g11 = dot(Su, Su), g12 = dot(Su, Sv), g22 = dot(Sv, Sv), r1 = dot(r, Su), r2 = dot(r, Sv), det = g11 * g22 - g12 * g12;
      if (!(Math.abs(det) > 1e-300)) break;
      const da = (r1 * g22 - r2 * g12) / det, db = (g11 * r2 - g12 * r1) / det;
      a = Math.min(s.U[1], Math.max(s.U[0], a + da)); b = Math.min(s.V[1], Math.max(s.V[0], b + db));
      if (Math.abs(da) < 1e-14 * (s.U[1] - s.U[0]) && Math.abs(db) < 1e-14 * (s.V[1] - s.V[0])) break;
    }
    return [a, b];
  };
  const near = (p: XY) => len(sub(s.ev(p[0], p[1]), x));
  const from = hint ?? s.last;
  let p = newton(from.p);
  if (near(p) > 1e-9 * s.size) {
    // (Grid points at a pole are skipped: their free parameter is arbitrary.)
    let best = s.grid[0], d = Infinity;
    for (const g of s.grid) { if (g.pole) continue; const e = (g.x[0] - x[0]) ** 2 + (g.x[1] - x[1]) ** 2 + (g.x[2] - x[2]) ** 2; if (e < d) { d = e; best = g; } }
    const q = newton(best.p); if (near(q) < near(p)) p = q;
  }
  from.p = p; if (hint) s.last.p = p;
  return p;
}
export const nurbsNormal = (s: Nurbs, p: XY): P3 => {
  const h = 1e-6, a = p[0] + h * (s.U[1] - s.U[0]) <= s.U[1] ? p[0] + h * (s.U[1] - s.U[0]) : p[0] - h * (s.U[1] - s.U[0]), b = p[1] + h * (s.V[1] - s.V[0]) <= s.V[1] ? p[1] + h * (s.V[1] - s.V[0]) : p[1] - h * (s.V[1] - s.V[0]);
  const q = s.ev(p[0], p[1]);
  return unit(scale(cross(sub(s.ev(a, p[1]), q), sub(s.ev(p[0], b), q)), Math.sign(a - p[0]) * Math.sign(b - p[1])));
};

export function canonicalFrame(axis: P3): { a: P3; e1: P3; e2: P3 } {
  const big = [0, 1, 2].reduce((m, i) => Math.abs(axis[i]) > Math.abs(axis[m]) ? i : m, 0), a = unit(axis[big] > 0 ? axis : scale(axis, -1));
  let e1: P3 = [1 - a[0] * a[0], -a[0] * a[1], -a[0] * a[2]];
  if (len(e1) < 0.5) e1 = [-a[1] * a[0], 1 - a[1] * a[1], -a[1] * a[2]];
  e1 = unit(e1); return { a, e1, e2: cross(a, e1) };
}
/** x in [−π, π). */
export const wrap = (x: number) => ((x + Math.PI) % TWO_PI + TWO_PI) % TWO_PI - Math.PI;
export function to2(f: { surf: Surf }, x: P3, hint?: { p: XY }): XY {
  const s = f.surf;
  if (s.kind === 'plane') { const d = sub(x, s.o); return [dot(d, s.e1), dot(d, s.e2)]; }
  if (s.kind === 'nurbs') { const p = nurbsParam(s, x, hint); return [p[0] * s.ku, p[1] * s.kv]; }
  const d = sub(x, s.c), th = Math.atan2(dot(d, s.e2), dot(d, s.e1));
  return [s.s * s.r * (s.ref + wrap(th - s.ref)), dot(d, s.a)];
}
export function to3(f: { surf: Surf }, p: XY): P3 {
  const s = f.surf;
  if (s.kind === 'plane') return add(s.o, add(scale(s.e1, p[0]), scale(s.e2, p[1])));
  if (s.kind === 'nurbs') return s.ev(Math.min(s.U[1], Math.max(s.U[0], p[0] / s.ku)), Math.min(s.V[1], Math.max(s.V[0], p[1] / s.kv)));
  const th = p[0] / (s.s * s.r);
  return add(add(s.c, scale(s.a, p[1])), add(scale(s.e1, s.r * Math.cos(th)), scale(s.e2, s.r * Math.sin(th))));
}
/**
 * A patch continued past its domain by its tangent plane at the nearest domain point (C¹ across the
 * edge, so Newton's method converges on points just outside; marching then stops at the edge itself).
 */
export function to3Extended(f: { surf: Surf }, p: XY): P3 {
  const s = f.surf;
  if (s.kind !== 'nurbs') return to3(f, p);
  const u = p[0] / s.ku, v = p[1] / s.kv, cu = Math.min(s.U[1], Math.max(s.U[0], u)), cv = Math.min(s.V[1], Math.max(s.V[0], v));
  const x = s.ev(cu, cv);
  if (cu === u && cv === v) return x;
  const h = 1e-7, hu = h * (s.U[1] - s.U[0]), hv = h * (s.V[1] - s.V[0]), ia = cu + hu <= s.U[1] ? cu + hu : cu - hu, ib = cv + hv <= s.V[1] ? cv + hv : cv - hv;
  const Su = scale(sub(s.ev(ia, cv), x), 1 / (ia - cu)), Sv = scale(sub(s.ev(cu, ib), x), 1 / (ib - cv));
  return add(x, add(scale(Su, u - cu), scale(Sv, v - cv)));
}
/** Outward normal of the face's material at x. */
export function normalOut(f: GFace, x: P3): P3 {
  const s = f.surf;
  if (s.kind === 'plane') return scale(s.n, f.out);
  if (s.kind === 'nurbs') return scale(nurbsNormal(s, nurbsParam(s, x)), s.sense * f.out);
  const d = sub(x, s.c), radial = unit(sub(d, scale(s.a, dot(d, s.a))));
  return scale(radial, s.s * f.out);
}

export function surfaceOf(face: BrepFace, tol: number): Surf {
  const S = surfaceOfFace(face, 'analytic Boolean'), sign = face.sense === 'forward' ? 1 : -1, [u0, u1] = surfaceDomain(S).u, [v0, v1] = surfaceDomain(S).v;
  const centre = evaluateSurface(S, (u0 + u1) / 2, (v0 + v1) / 2), du = 1e-6 * (u1 - u0), dv = 1e-6 * (v1 - v0);
  const nParam = unit(cross(sub(evaluateSurface(S, (u0 + u1) / 2 + du, (v0 + v1) / 2), centre), sub(evaluateSurface(S, (u0 + u1) / 2, (v0 + v1) / 2 + dv), centre)));
  const outward = scale(nParam, sign);
  if (S.degreeU === 1 && S.degreeV === 1 && S.controlPoints.length === 2 && S.controlPoints[0].length === 2) {
    // (The normal from the corners, ∂u × ∂v at the centre: a difference quotient over a sliver's width loses
    // digits, and a tilted plane no longer closes the shell.)
    const [[p00, p01], [p10, p11]] = S.controlPoints as P3[][], e1 = unit(sub(p10, p00));
    const n = scale(unit(cross(add(sub(p10, p00), sub(p11, p01)), add(sub(p01, p00), sub(p11, p10)))), sign), e2 = cross(n, e1);
    if (Math.abs(dot(sub(p11, p00), n)) > tol) throw new BrepError('GEOMETRY', `analytic Boolean: face ${face.id} is a twisted bilinear patch`);
    return { kind: 'plane', o: p00, n, e1, e2: unit(e2) };
  }
  if (S.degreeV === 1 && S.controlPoints[0]?.length === 2) {
    const base: Curve = { kind: 'curve', id: 'base', degree: S.degreeU, knots: S.knotsU, controlPoints: S.controlPoints.map(r => r[0]), weights: S.weights.map(w => w[0]) };
    const circle = circleOf(base);
    const axis = sub(S.controlPoints[0][1] as P3, S.controlPoints[0][0] as P3);
    // An extrusion only when every row moves by the same vector (a loft between circles is not one).
    const translate = S.controlPoints.every((r, i) => len(sub(sub(r[1] as P3, r[0] as P3), axis)) <= tol && S.weights[i][0] === S.weights[i][1]);
    if (circle && len(axis) > 0 && translate) {
      const { a, e1, e2 } = canonicalFrame(axis), cplane = unit(cross(sub(base.controlPoints[0] as P3, circle.c), sub(base.controlPoints[2] as P3, circle.c)));
      // A circle swept along its axis is a cylinder; any other sweep (a cone, an oblique extrusion) is general.
      if (Math.abs(Math.abs(dot(cplane, a)) - 1) > 1e-9) return nurbsOf(S, sign as 1 | -1);
      const d = sub(centre, circle.c), radial = unit(sub(d, scale(a, dot(d, a))));
      return { kind: 'cylinder', c: circle.c, a, e1, e2, r: circle.r, s: dot(outward, radial) > 0 ? 1 : -1, ref: Math.atan2(dot(d, e2), dot(d, e1)) };
    }
  }
  return nurbsOf(S, sign as 1 | -1);
}

/**
 * The analytic form of a B-rep face's surface: a plane (point and outward normal), a circular
 * cylinder (axis point, unit axis, radius; `out` +1 when the outward normal points away from the axis),
 * or `other` for any other surface.
 */
export type FaceGeometry = { readonly kind: 'plane'; readonly o: P3; readonly n: P3 } | { readonly kind: 'cylinder'; readonly c: P3; readonly a: P3; readonly r: number; readonly out: 1 | -1 } | { readonly kind: 'other' };
export function readFaceGeometry(face: BrepFace, scaleMM = 1): FaceGeometry {
  // (A facet face: a plane when the whole region is flat — sketches, mates, glue and sections keep working on a
  // flat mesh face — else other. Never thrown on.)
  if (face.surface.kind === 'facets') {
    const plane = facetPlane(face.surface); if (!plane) return { kind: 'other' };
    const s = face.sense === 'forward' ? 1 : -1;
    return { kind: 'plane', o: plane.origin, n: [plane.normal[0] * s, plane.normal[1] * s, plane.normal[2] * s] };
  }
  const s = surfaceOf(face, linearToleranceMM(scaleMM) * 10);
  if (s.kind === 'plane') return { kind: 'plane', o: s.o, n: s.n };
  if (s.kind === 'cylinder') return { kind: 'cylinder', c: s.c, a: s.a, r: s.r, out: s.s };
  return { kind: 'other' };
}
