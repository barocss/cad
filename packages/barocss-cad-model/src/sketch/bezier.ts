// Bézier curves of the sketcher (D354): a quadratic (3 control points) or cubic (4) curve of the sketch plane. The curve
// leaves the first control point along the first leg and arrives along the last, and does not pass through the middle ones.
import type { SketchPlane } from './plane';
import { toWorld } from './plane';
import type { NurbsCurve } from '../engine/curveSource';
import type { Vec3 } from '../engine/mesh';
import type { XY as P2 } from '../doc/drawingTypes';


/** The point of the curve at t in [0, 1] (de Casteljau). */
export function bezierPoint(poles: readonly P2[], t: number): P2 {
  let q = poles.map(p => [p[0], p[1]] as P2);
  while (q.length > 1) q = q.slice(1).map((b, i) => [q[i][0] + (b[0] - q[i][0]) * t, q[i][1] + (b[1] - q[i][1]) * t] as P2);
  return q[0];
}

/** The derivative at t: n · de Casteljau of the leg vectors (n = degree). */
export function bezierTangent(poles: readonly P2[], t: number): P2 {
  const legs = poles.slice(1).map((b, i) => [b[0] - poles[i][0], b[1] - poles[i][1]] as P2);
  const d = bezierPoint(legs, t), n = poles.length - 1;
  return [n * d[0], n * d[1]];
}

/** n + 1 points along the curve at equal steps of t (display). */
export function bezierSamples(poles: readonly P2[], n = 32): P2[] {
  return Array.from({ length: n + 1 }, (_, k) => bezierPoint(poles, k / n));
}

/** The curve as one polynomial NURBS span in 3D: degree = poles − 1, knots 0…0 1…1, the poles on the plane, weights 1. Throws the `bezierError` reason for poles that make no curve. */
export function bezierCurve(plane: SketchPlane, poles: readonly P2[]): NurbsCurve {
  const why = bezierError(poles); if (why) throw new Error(why);
  const d = poles.length - 1;
  return { degree: d, knots: [...Array(d + 1).fill(0), ...Array(d + 1).fill(1)], points: poles.map(p => toWorld(plane, p) as Vec3), weights: poles.map(() => 1) };
}

const EPS = 1e-9;
const isP2 = (p: unknown): p is P2 => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

const GL8_T = Object.freeze([
  0.0198550717512319, 0.1016667612931866, 0.2372337950418355, 0.4082826787521751,
  0.5917173212478249, 0.7627662049581645, 0.8983332387068134, 0.9801449282487681,
] as const);
const GL8_W = Object.freeze([
  0.0506142681451881, 0.1111905172266872, 0.1568533229389436, 0.1813418916891810,
  0.1813418916891810, 0.1568533229389436, 0.1111905172266872, 0.0506142681451881,
] as const);

export const CUBIC_BEZIER_KNOTS: readonly number[] = Object.freeze([0, 0, 0, 0, 1, 1, 1, 1] as const);

/** Whether `x` is a well-formed `{ cp1: P2, cp2: P2 }` cubic Bézier handle pair. */
export function wellFormedBezierSegment(x: unknown): x is { readonly cp1: P2; readonly cp2: P2 } {
  const s = x as { cp1?: unknown; cp2?: unknown } | null;
  return !!s && typeof s === 'object' && isP2(s.cp1) && isP2(s.cp2);
}

/** Exact De Casteljau split of a 2D cubic Bézier `[a, cp1, cp2, b]` at `t ∈ [0, 1]`. */
export function splitCubicBezier(
  a: P2,
  cp1: P2,
  cp2: P2,
  b: P2,
  t: number,
): { point: P2; left: { cp1: P2; cp2: P2 }; right: { cp1: P2; cp2: P2 } } {
  const lerp = (p: P2, q: P2): P2 => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  const m0 = lerp(a, cp1);
  const m1 = lerp(cp1, cp2);
  const m2 = lerp(cp2, b);
  const q0 = lerp(m0, m1);
  const q1 = lerp(m1, m2);
  const point = lerp(q0, q1);
  return { point, left: { cp1: m0, cp2: q0 }, right: { cp1: q1, cp2: m2 } };
}

/** Exact De Casteljau sub-segment of a 2D cubic Bézier `[a, cp1, cp2, b]` on `[t0, t1] ⊆ [0, 1]`. */
export function subCubicBezier(
  a: P2,
  cp1: P2,
  cp2: P2,
  b: P2,
  t0: number,
  t1: number,
): { cp1: P2; cp2: P2 } {
  if (t0 <= 0 && t1 >= 1) return { cp1: [cp1[0], cp1[1]], cp2: [cp2[0], cp2[1]] };
  const s1 = t1 < 1 ? splitCubicBezier(a, cp1, cp2, b, t1) : { point: b, left: { cp1, cp2 } };
  if (t0 <= 0) return { cp1: [s1.left.cp1[0], s1.left.cp1[1]], cp2: [s1.left.cp2[0], s1.left.cp2[1]] };
  const u = t1 > 1e-15 ? t0 / t1 : 0;
  const s0 = splitCubicBezier(a, s1.left.cp1, s1.left.cp2, s1.point, u);
  return { cp1: [s0.right.cp1[0], s0.right.cp1[1]], cp2: [s0.right.cp2[0], s0.right.cp2[1]] };
}

/** Exact arc length of a 2D cubic Bézier `[a, cp1, cp2, b]` via 8-point Gauss-Legendre quadrature (4 sub-intervals). */
export function cubicBezierArcLength(a: P2, cp1: P2, cp2: P2, b: P2): number {
  const poles: readonly P2[] = [a, cp1, cp2, b];
  const sub = 4;
  let sum = 0;
  for (let s = 0; s < sub; s++) {
    const t0 = s / sub;
    const dt = 1 / sub;
    for (let k = 0; k < 8; k++) {
      const [dx, dy] = bezierTangent(poles, t0 + dt * GL8_T[k]);
      sum += GL8_W[k] * Math.hypot(dx, dy) * dt;
    }
  }
  return sum;
}

/** Exact tight 2D bounding box of a cubic Bézier `[a, cp1, cp2, b]` via analytic derivative roots `B'(t) = 0`. */
export function cubicBezierBounds(a: P2, cp1: P2, cp2: P2, b: P2): { readonly min: P2; readonly max: P2 } {
  let minX = Math.min(a[0], b[0]);
  let maxX = Math.max(a[0], b[0]);
  let minY = Math.min(a[1], b[1]);
  let maxY = Math.max(a[1], b[1]);
  const poles: readonly P2[] = [a, cp1, cp2, b];
  const roots: number[] = [];
  for (let axis = 0; axis < 2; axis++) {
    const c0 = a[axis], c1 = cp1[axis], c2 = cp2[axis], c3 = b[axis];
    const qa = -c0 + 3 * c1 - 3 * c2 + c3;
    const qb = 2 * (c0 - 2 * c1 + c2);
    const qc = c1 - c0;
    if (Math.abs(qa) <= 1e-14) {
      if (Math.abs(qb) > 1e-14) roots.push(-qc / qb);
    } else {
      const disc = qb * qb - 4 * qa * qc;
      if (disc >= 0) {
        const sq = Math.sqrt(disc);
        roots.push((-qb - sq) / (2 * qa), (-qb + sq) / (2 * qa));
      }
    }
  }
  for (let i = 0; i < roots.length; i++) {
    const t = roots[i];
    if (!(t > 0 && t < 1)) continue;
    const p = bezierPoint(poles, t);
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  }
  return { min: [minX, minY], max: [maxX, maxY] };
}

/** Converts one exact 2D cubic Bézier edge `[a, cp1, cp2, b]` into a polynomial degree-3 NURBS loop segment. */
export function cubicBezierToNurbsSegment(
  a: P2,
  cp1: P2,
  cp2: P2,
  b: P2,
): { kind: 'nurbs'; start: P2; degree: number; knots: number[]; controlPoints: P2[]; weights: number[] } {
  return {
    kind: 'nurbs',
    start: [a[0], a[1]],
    degree: 3,
    knots: [...CUBIC_BEZIER_KNOTS],
    controlPoints: [[a[0], a[1]], [cp1[0], cp1[1]], [cp2[0], cp2[1]], [b[0], b[1]]],
    weights: [1, 1, 1, 1],
  };
}

/** Extracts exact cubic Bézier handles `{ cp1, cp2 }` from a single-span polynomial degree-3 (or degree-elevated degree-2) NURBS segment. */
export function nurbsSegmentToCubicBezier(
  seg: {
    readonly degree: number;
    readonly controlPoints: readonly (readonly [unknown, unknown])[];
    readonly weights?: readonly number[];
  },
): { cp1: P2; cp2: P2 } | null {
  if (seg.weights && seg.weights.some(w => Math.abs(Number(w) - 1) > 1e-9)) return null;
  const pts: P2[] = seg.controlPoints.map(p => [Number(p[0]), Number(p[1])] as P2);
  if (pts.some(p => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) return null;
  if (seg.degree === 3 && pts.length === 4) {
    return { cp1: [pts[1][0], pts[1][1]], cp2: [pts[2][0], pts[2][1]] };
  }
  if (seg.degree === 2 && pts.length === 3) {
    // Exact degree elevation from quadratic [P0, Q1, P2] to cubic [P0, CP1, CP2, P2]:
    const [p0, q1, p2] = pts;
    return {
      cp1: [(p0[0] + 2 * q1[0]) / 3, (p0[1] + 2 * q1[1]) / 3],
      cp2: [(p2[0] + 2 * q1[0]) / 3, (p2[1] + 2 * q1[1]) / 3],
    };
  }
  return null;
}

/** A stored Bézier shape: kind 'bezier', 3 or 4 finite [x, y] poles (anything else is ignored on reopen and never drawn). */
export function wellFormedBezier(x: unknown): x is { kind: 'bezier'; poles: P2[] } {
  const s = x as { kind?: unknown; poles?: unknown } | null;
  return !!s && typeof s === 'object' && s.kind === 'bezier' && Array.isArray(s.poles) && (s.poles.length === 3 || s.poles.length === 4) && s.poles.every(isP2);
}

/** Why these poles make no usable curve, or null: not 3 or 4 points, all coincident, or end points that coincide with every pole on one line. */
export function bezierError(poles: unknown): string | null {
  if (!Array.isArray(poles) || !(poles.length === 3 || poles.length === 4) || !poles.every(isP2)) return 'A Bézier curve needs three or four finite control points.';
  const p = poles as P2[], d = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const far = p.reduce((m, q) => d(q, p[0]) > d(m, p[0]) ? q : m, p[0]), reach = d(far, p[0]);
  if (reach < EPS) return 'The control points all coincide: that is a point, not a curve.';
  if (d(p[0], p[p.length - 1]) < EPS) {
    const ux = (far[0] - p[0][0]) / reach, uy = (far[1] - p[0][1]) / reach;
    if (p.every(q => Math.abs((q[0] - p[0][0]) * uy - (q[1] - p[0][1]) * ux) < EPS)) return 'The end points coincide and the control points lie on a line: the curve doubles back on itself.';
  }
  return null;
}
