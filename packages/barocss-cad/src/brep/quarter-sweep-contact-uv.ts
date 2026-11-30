// Private numerical binding for the already qualified quarter-Sweep torus support.
// This fits a pcurve; it does not change the canonical edge, carrier or D1 policy.
import { curveD1Evaluator, surfaceD1Evaluator } from '../core/derivatives.js';
import { curveDomain, surfaceDomain, validateCurve } from '../core/math.js';
import { add, dot, len, scale, sub } from '../core/vec3.js';
import { invertOn, sheetOf } from '../blend/rolling-ball.js';
import { geometryScaleMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';

type XY = [number, number];
interface Sample { t: number; uv: Point; derivative: Point }
interface Span { a: Sample; b: Sample }
class BindingRefusal extends Error {}
const refuse = (): never => { throw new BindingRefusal(); };
const distance = (a: Point, b: Point) => len(sub(a, b));
const MAX_SPANS = 31; // 2N + 2 poles for the C1 cubic, within the existing 64-pole limit.
const MAX_CHAIN_RESIDUAL = 5e-8; // Leave margin below the unchanged 1e-7 contact policy.

/** Keep native derivatives at a representation seam private to this qualified carrier.
 * The two exact original Bezier pieces use ORIGINAL V units, including at endpoints.
 * Public surface D1 continues to refuse its exact C0 interior knot. */
function torusD1(surface: Surface) {
  if (surface.degreeU !== 2 || surface.degreeV !== 2 || surface.controlPoints.length !== 3
    || surface.controlPoints.some(row => row.length !== 5) || surface.knotsU.length !== 6
    || surface.knotsV.length !== 8) refuse();
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(surface), seam = surface.knotsV[3];
  if (!(v0 < seam && seam < v1) || surface.knotsV[4] !== seam) refuse();
  const piece = (first: number, lo: number, hi: number): Surface => ({ ...surface,
    knotsV: [lo, lo, lo, hi, hi, hi],
    controlPoints: surface.controlPoints.map(row => row.slice(first, first + 3)),
    weights: surface.weights.map(row => row.slice(first, first + 3)),
  });
  const left = surfaceD1Evaluator(piece(0, v0, seam)), right = surfaceD1Evaluator(piece(2, seam, v1));
  const at = (u: number, v: number) => {
    if (u < u0 || u > u1 || v < v0 || v > v1) refuse();
    if (v !== seam) return v < seam ? left(u, v) : right(u, v);
    const a = left(u, v), b = right(u, v);
    // A physical torus seam needs both native derivatives, not an assumed normal.
    const coordinateScale = Math.max(1, geometryScaleMM([a.point, b.point]));
    if (distance(a.point, b.point) > 512 * Number.EPSILON * coordinateScale
      || distance(a.du, b.du) > 512 * Number.EPSILON * Math.max(1, len(a.du), len(b.du))
      || distance(a.dv, b.dv) > 512 * Number.EPSILON * Math.max(1, len(a.dv), len(b.dv))) refuse();
    return a;
  };
  return { at, u0, u1, v0, v1 };
}

/** A scaled Gram solve in the actual original surface basis, in native parameter units. */
function chartDerivative(du: Point, dv: Point, tangent: Point): XY {
  const lu = len(du), lv = len(dv);
  if (!(lu > 0 && lv > 0 && Number.isFinite(lu) && Number.isFinite(lv))) refuse();
  const a = scale(du, 1 / lu), b = scale(dv, 1 / lv), c = dot(a, b), determinant = 1 - c * c;
  if (!(determinant > 256 * Number.EPSILON)) refuse();
  const r = dot(a, tangent), s = dot(b, tangent);
  const result: XY = [(r - c * s) / (determinant * lu), (s - c * r) / (determinant * lv)];
  if (!result.every(Number.isFinite)) refuse();
  return result;
}

function composite(spans: Span[]): Curve {
  const poles: Point[] = [], knots: number[] = [];
  const first = spans[0].a.t, last = spans[spans.length - 1].b.t;
  knots.push(first, first, first, first);
  // Removing each shared Hermite endpoint and one of its triple knots gives a C1 cubic.
  // At a join J, insertion reconstructs J=(hR*B2+hL*C1)/(hL+hR).
  for (let i = 0; i < spans.length; i++) {
    const { a, b } = spans[i], h = (b.t - a.t) / 3;
    if (i === 0) poles.push(a.uv);
    poles.push(add(a.uv, scale(a.derivative, h)), sub(b.uv, scale(b.derivative, h)));
    if (i === spans.length - 1) poles.push(b.uv);
    else knots.push(b.t, b.t);
  }
  knots.push(last, last, last, last);
  return { kind: 'curve', id: 'quarter-sweep-contact-uv', degree: 3, knots,
    controlPoints: poles, weights: poles.map(() => 1) };
}

/** Fit the SAME canonical t on the original, fixed native torus.
 * Acceptance is a bounded sampled fit on EVERY knot span, not a whole-span certificate.
 * All inversion/refinement limits fail atomically, without changing edge/carrier tolerances. */
export function fitQuarterSweepTorusPcurve(edge: Curve, surface: Surface, tolerance: number): Curve | undefined {
  try {
    if (!(Number.isFinite(tolerance) && tolerance > 0)) refuse();
    const carrier = torusD1(surface), sheet = sheetOf(surface, 'forward'), edgeAt = curveD1Evaluator(edge);
    const [lo, hi] = curveDomain(edge), cache = new Map<number, Sample>();
    const inside = (q: Point) => q[0] >= carrier.u0 && q[0] <= carrier.u1 && q[1] >= carrier.v0 && q[1] <= carrier.v1;
    const clamp = (q: XY): XY => [Math.max(carrier.u0, Math.min(carrier.u1, q[0])), Math.max(carrier.v0, Math.min(carrier.v1, q[1]))];
    const sample = (t: number, hint?: Point): Sample => {
      const existing = cache.get(t); if (existing) return existing;
      const target = edgeAt(t), speed = len(target.derivative);
      if (!(speed > 0 && Number.isFinite(speed))) refuse();
      let q = clamp(invertOn(sheet, target.point, hint ? [hint[0], hint[1]] : undefined));
      // The legacy inverter is only a seed. Refine with analytic original native derivatives.
      for (let iteration = 0; iteration < 16; iteration++) {
        const native = carrier.at(...q), error = sub(target.point, native.point), gap = len(error);
        const step = chartDerivative(native.du, native.dv, error);
        let next = q, moved = false;
        for (let damping = 1; damping >= 1 / 1024; damping /= 2) {
          const proposed = clamp([q[0] + damping * step[0], q[1] + damping * step[1]]);
          if (distance(carrier.at(...proposed).point, target.point) < gap) { next = proposed; moved = true; break; }
        }
        if (!moved) break;
        q = next;
      }
      const native = carrier.at(...q), derivative = chartDerivative(native.du, native.dv, target.derivative);
      const chain = add(scale(native.du, derivative[0]), scale(native.dv, derivative[1]));
      if (distance(native.point, target.point) > tolerance / 2
        || distance(chain, target.derivative) / speed > MAX_CHAIN_RESIDUAL) refuse();
      const result: Sample = { t, uv: [q[0], q[1], 0], derivative: [derivative[0], derivative[1], 0] };
      cache.set(t, result); return result;
    };
    // Every original canonical span is retained as a fit boundary. No UI sampling alignment.
    const boundaries = [...new Set(edge.knots.filter(t => t >= lo && t <= hi))];
    if (boundaries.length - 1 > MAX_SPANS) refuse();
    let previous: Sample | undefined;
    const values = boundaries.map(t => { const current = sample(t, previous?.uv); previous = current; return current; });
    const spans: Span[] = values.slice(1).map((b, i) => ({ a: values[i], b }));
    for (;;) {
      const fit = composite(spans);
      if (fit.controlPoints.length > 64 || fit.controlPoints.some(p => !inside(p))) refuse();
      validateCurve(fit);
      const uvAt = curveD1Evaluator(fit), bad: number[] = [];
      for (let i = 0; i < spans.length; i++) {
        const { a, b } = spans[i]; let rejected = false;
        // Include actual C1 join parameters, both endpoints and sixteen interior subintervals.
        for (let k = 0; k <= 16; k++) {
          const t = k === 0 ? a.t : k === 16 ? b.t : a.t + (b.t - a.t) * k / 16;
          const uv = uvAt(t), target = edgeAt(t), speed = len(target.derivative);
          if (!(speed > 0 && Number.isFinite(speed))) { rejected = true; break; }
          if (!inside(uv.point)) { rejected = true; break; }
          const native = carrier.at(uv.point[0], uv.point[1]);
          const chain = add(scale(native.du, uv.derivative[0]), scale(native.dv, uv.derivative[1]));
          if (distance(native.point, target.point) > tolerance / 2
            || distance(chain, target.derivative) / speed > MAX_CHAIN_RESIDUAL) { rejected = true; break; }
        }
        if (rejected) bad.push(i);
      }
      if (!bad.length) return fit;
      if (spans.length + bad.length > MAX_SPANS) refuse();
      // Split all failed spans together. Shared cached endpoint/derivative ownership is retained.
      for (const i of bad.reverse()) {
        const { a, b } = spans[i], t = a.t + (b.t - a.t) / 2;
        if (!(a.t < t && t < b.t)) refuse();
        const middle = sample(t, scale(add(a.uv, b.uv), .5));
        spans.splice(i, 1, { a, b: middle }, { a: middle, b });
      }
    }
  } catch (error) {
    if (error instanceof BindingRefusal) return undefined;
    throw error;
  }
}
