// Recognising a NURBS patch as a surface of revolution: rows in one direction are circles about one
// axis (or poles), and the boundary across them is a line or an arc in a plane through the axis — the
// patches revolve, STEP import and drafted or rounded features make (cones, spheres, tori).
import { circleOf } from '../../brep/brep-tessellate.js';
import { cross, dot, len, sub, unit, subScaled, clamp, len2, unitCross } from '../../core/vec3.js';
import type { Point, Surface, XY } from '../../types.js';

import { evaluateCurve, makeCurve } from '../../core/math.js';

/** About the axis through c along a (frame e1, e2): the meridian profile in (ρ, h), h along a from c. */
export interface Revolution {
  readonly c: Point; readonly a: Point; readonly e1: Point; readonly e2: Point;
  readonly profile: { readonly kind: 'line'; readonly p: XY; readonly q: XY } | { readonly kind: 'arc'; readonly c: XY; readonly r: number };
  /** The patch: angles th0 → th0 + span about the axis; along the profile s0 → s1 (a line's share p → q, an arc's angle). */
  readonly patch?: { readonly th0: number; readonly span: number; readonly s0: number; readonly s1: number };
}
const TAU = 2 * Math.PI, wrap = (x: number) => ((x % TAU) + TAU) % TAU;
const proj = (R: Revolution, x0: number, x1: number, x2: number) => {
  const dx = x0 - R.c[0], dy = x1 - R.c[1], dz = x2 - R.c[2], [ax, ay, az] = R.a, h = dx * ax + dy * ay + dz * az;
  const rho = Math.hypot(dx - ax * h, dy - ay * h, dz - az * h), pr = R.profile;
  const sc = Math.max(1, Math.abs(x0), Math.abs(x1), Math.abs(x2), Math.abs(h),
    pr.kind === 'line' ? Math.hypot(pr.p[0], pr.p[1]) + Math.hypot(pr.q[0], pr.q[1]) : pr.r + Math.hypot(pr.c[0], pr.c[1]));
  const axial = rho <= 1e-12 * sc;
  const th = axial ? (R.patch ? R.patch.th0 + 0.5 * R.patch.span : 0)
    : Math.atan2(dx * R.e2[0] + dy * R.e2[1] + dz * R.e2[2], dx * R.e1[0] + dy * R.e1[1] + dz * R.e1[2]);
  const s = pr.kind === 'line'
    ? ((rho - pr.p[0]) * (pr.q[0] - pr.p[0]) + (h - pr.p[1]) * (pr.q[1] - pr.p[1])) / ((pr.q[0] - pr.p[0]) ** 2 + (pr.q[1] - pr.p[1]) ** 2)
    : Math.atan2(h - pr.c[1], rho - pr.c[0]);
  return { axial, th, s };
};
/** A point's place on a surface of revolution: its angle about the axis and its profile coordinate. */
export function revolutionCoords(R: Revolution, x: Point): [number, number] {
  const q = proj(R, x[0], x[1], x[2]);
  return [q.th, q.s];
}
/** Zero-allocation patch margin at world coordinates (x, y, z). */
export function patchMarginXYZ(R: Revolution, x0: number, x1: number, x2: number): number {
  const P = R.patch;
  if (!P) return Infinity;
  const { axial, th, s } = proj(R, x0, x1, x2);
  const a = wrap(th - P.th0);
  const angle = P.span <= 0 ? -Infinity : axial ? Infinity : a <= P.span ? Math.min(a, P.span - a) : -Math.min(a - P.span, TAU - a);
  if (R.profile.kind === 'line') return Math.min(angle, Math.min(s - P.s0, P.s1 - s));
  const lo = P.s0 < P.s1 ? P.s0 : P.s1, span = Math.abs(P.s1 - P.s0), w = wrap(s - lo);
  return Math.min(angle, w <= span ? Math.min(w, span - w) : -Math.min(w - span, TAU - w));
}
/** Whether a point's coordinates lie on the patch (with a margin in angle and profile). */
export function onPatch(R: Revolution, x: Point, margin = 1e-9): boolean {
  if (!R.patch) return true;
  return patchMarginXYZ(R, x[0], x[1], x[2]) >= -margin;
}

/**
 * How far a point lies inside the patch (> 0) or outside it (< 0): the nearer of its angle's distance from the patch's
 * ends and its profile coordinate's (each in its own units; the sign is what counts, and it is continuous across them).
 */
export function patchMargin(R: Revolution, x: Point): number {
  return patchMarginXYZ(R, x[0], x[1], x[2]);
}

export function revolutionOf(S: Surface, size: number): Revolution | null {
  const arcSpan = (crv: ReturnType<typeof makeCurve>, a0: number, a1: number, fn: (p: Point) => number): [number, number] => {
    const f0 = fn(evaluateCurve(crv, a0)), fE = wrap(fn(evaluateCurve(crv, a1)) - f0) || TAU, fM = wrap(fn(evaluateCurve(crv, 0.5 * (a0 + a1))) - f0);
    const sp = fM <= fE ? fE : TAU - fE;
    return [fM <= fE ? f0 : f0 - sp, sp];
  };
  for (const along of [0, 1] as const) {
    const rows = along === 0 ? S.controlPoints[0].map((_, j) => S.controlPoints.map(r => r[j])) : S.controlPoints;
    const wts = along === 0 ? S.weights[0].map((_, j) => S.weights.map(r => r[j])) : S.weights;
    const deg = along === 0 ? S.degreeU : S.degreeV, knots = along === 0 ? S.knotsU : S.knotsV;
    if (deg !== 2) continue;
    // (A row through an interior profile point has its weights scaled by that point's: the same circle.)
    const circles = rows.map((cps, j) => cps.every(q => len(sub(q as Point, cps[0] as Point)) < 1e-9 * size) ? 'pole' as const
      : circleOf(makeCurve('r', 2, [...knots], cps, wts[j].map(w => w / wts[j][0]))));
    if (circles.some(c => c === null)) continue;
    const real = circles.filter((c): c is NonNullable<ReturnType<typeof circleOf>> => !!c && c !== 'pole');
    if (!real.length) continue;
    const a = unitCross(real[0].e1, real[0].e2), c = real[0].c;
    if (!real.every(q => len(cross(unitCross(q.e1, q.e2), a)) < 1e-9 && len(cross(sub(q.c, c), a)) < 1e-7 * size)) continue;
    const prof: Point[] = rows.map(r => r[0] as Point), pw = wts.map(w => w[0]), pk = along === 0 ? S.knotsV : S.knotsU, pd = along === 0 ? S.degreeV : S.degreeU;
    const e1 = unit(Math.abs(a[0]) < 0.9 ? cross([1, 0, 0], a) : cross([0, 1, 0], a)), e2 = cross(a, e1);
    const mc = makeCurve('p', pd, [...pk], prof, pw.map(w => w / pw[0])), t0 = pk[pd], t1 = pk[prof.length];
    let bestR = -1, ur: Point = e1;
    for (let m = 0; m <= 4; m++) {
      const d = sub(evaluateCurve(mc, t0 + ((t1 - t0) * m) / 4), c), rv = subScaled(d, a, dot(d, a)), rl = len(rv);
      if (rl > bestR) { bestR = rl; if (rl > 0) ur = unit(rv); }
    }
    const mer = (p: Point): XY => { const d = sub(p, c); return [dot(d, ur), dot(d, a)]; };
    let row = circles.findIndex((q, j) => q !== 'pole' && dot(sub(rows[j][0] as Point, c), ur) > 0);
    if (row < 0) row = circles.findIndex(q => q !== 'pole');
    const cps = rows[row], mcRow = makeCurve('r', 2, [...knots], cps, wts[row].map(w => w / wts[row][0]));
    const [start, span] = arcSpan(mcRow, knots[2], knots[cps.length], p => { const d = sub(p, c); return Math.atan2(dot(d, e2), dot(d, e1)); });
    if (pd === 1 && prof.length === 2) {
      const p0 = mer(prof[0]), p1 = mer(prof[1]);
      return { c, a, e1, e2, profile: { kind: 'line', p: [Math.max(0, p0[0]), p0[1]], q: [Math.max(0, p1[0]), p1[1]] }, patch: { th0: start, span, s0: 0, s1: 1 } };
    }
    const k = circleOf(mc);
    if (k && Math.abs(dot(unitCross(k.e1, k.e2), a)) < 1e-9) {
      const C = mer(k.c), [fstart, fs] = arcSpan(mc, t0, t1, p => { const m = mer(p); return Math.atan2(m[1] - C[1], m[0] - C[0]); });
      return { c, a, e1, e2, profile: { kind: 'arc', c: C, r: k.r }, patch: { th0: start, span, s0: fstart, s1: fstart + fs } };
    }
  }
  return null;
}

/** Where two meridian profiles cross, (ρ, h) — lines extended, circles whole; ρ ≥ 0 only. */
export function profileCrossings(A: Revolution['profile'], B: Revolution['profile'], tol: number): XY[] {
  const lineOf = (p: Revolution['profile'] & { kind: 'line' }) => { const d: XY = [p.q[0] - p.p[0], p.q[1] - p.p[1]], l = len2(d); return { o: p.p, d: [d[0] / l, d[1] / l] as XY }; };
  const out: XY[] = [];
  if (A.kind === 'line' && B.kind === 'line') {
    const a = lineOf(A), b = lineOf(B), det = a.d[0] * -b.d[1] - a.d[1] * -b.d[0];
    if (Math.abs(det) < 1e-12) return [];
    const rx = b.o[0] - a.o[0], ry = b.o[1] - a.o[1], s = (rx * -b.d[1] - ry * -b.d[0]) / det;
    out.push([a.o[0] + a.d[0] * s, a.o[1] + a.d[1] * s]);
  } else if (A.kind === 'arc' && B.kind === 'arc') {
    const dx = B.c[0] - A.c[0], dy = B.c[1] - A.c[1], D = Math.hypot(dx, dy);
    const gap = Math.min(A.r + B.r - D, D - Math.abs(A.r - B.r));
    if (D < tol || gap < -tol) return [];
    const ux = dx / D, uy = dy / D, x = (D * D + (A.r - B.r) * (A.r + B.r)) / (2 * D);
    if (gap <= tol) {
      const xc = clamp(x, -A.r, A.r);
      out.push([A.c[0] + ux * xc, A.c[1] + uy * xc]);
    } else {
      const h = Math.sqrt(Math.max(0, (A.r - Math.abs(x)) * (A.r + Math.abs(x))));
      out.push([A.c[0] + ux * x - uy * h, A.c[1] + uy * x + ux * h]);
      if (h > tol) out.push([A.c[0] + ux * x + uy * h, A.c[1] + uy * x - ux * h]);
    }
  } else {
    const L = lineOf((A.kind === 'line' ? A : B) as Revolution['profile'] & { kind: 'line' }), C = (A.kind === 'arc' ? A : B) as Revolution['profile'] & { kind: 'arc' };
    const fx = L.o[0] - C.c[0], fy = L.o[1] - C.c[1], b = fx * L.d[0] + fy * L.d[1];
    // Test normal clearance against tol so floating-point noise on large coordinates never splits or drops tangencies.
    const dist = Math.abs(fx * L.d[1] - fy * L.d[0]), gap = C.r - dist;
    if (gap < -tol) return [];
    const r = gap <= tol ? 0 : Math.sqrt(Math.max(0, (C.r - dist) * (C.r + dist)));
    for (const s of r > tol ? [-b - r, -b + r] : [-b]) out.push([L.o[0] + L.d[0] * s, L.o[1] + L.d[1] * s]);
  }
  return out.filter(p => p[0] > -tol).map(p => [Math.max(0, p[0]), p[1]]);
}
