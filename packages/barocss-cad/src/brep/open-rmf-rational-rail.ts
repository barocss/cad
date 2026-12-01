import { curveD1Evaluator } from '../core/derivatives.js';
import { curveEvaluator } from '../core/math.js';
import { dist, len, scale, sub, unit } from '../core/vec3.js';
import type { Curve, Point } from '../types.js';

export type OpenRmfStation = { parameter: number; center: Point; tangent: Point };

/** Clamped open NURBS rails (degree 3–5) admit up to 20 knot spans and multiplicity ≤ degree at each interior knot. */
export function hasSupportedMultiSpanInterior(knots: readonly number[], interior: readonly number[], degree = 3): boolean {
  if (degree < 3 || degree > 5 || knots.length < 3 || knots.length > 21) return false;
  const joins = [...new Set(interior)];
  return joins.length === knots.length - 2 && joins.every((knot, i) => knot === knots[i + 1])
    && interior.every((knot, i) => (i === 0 || knot >= interior[i - 1]) && knot !== interior[i + degree]);
}

export function hasSupportedRationalKnots(path: Curve, knots: readonly number[]): boolean {
  const degree = path.degree, poleCount = path.controlPoints.length;
  if (degree < 3 || degree > 5 || knots.length < 2 || knots.length > 21 || path.knots.length !== poleCount + degree + 1
    || path.weights.length !== poleCount || path.weights.some(weight => !Number.isFinite(weight) || weight <= 0)) return false;
  const start = knots[0], end = knots[knots.length - 1], interior = path.knots.slice(degree + 1, -(degree + 1));
  if (knots.length === 2 && poleCount !== degree + 1) return false;
  if (knots.length >= 3 && !hasSupportedMultiSpanInterior(knots, interior, degree)) return false;
  const expected = [...Array<number>(degree + 1).fill(start), ...interior, ...Array<number>(degree + 1).fill(end)];
  return path.knots.length === expected.length && path.knots.every((knot, i) => knot === expected[i]);
}

/** Quotient velocity and the second-derivative term needed for normal curvature at the start. */
export function rationalRailStart(path: Curve, knots: readonly number[]): { velocity: Point; accelerationForFold: Point } {
  const degree = path.degree;
  const [p0, p1, p2] = path.controlPoints;
  const [w0, w1, w2] = path.weights;
  const ratio1 = w1 / w0, ratio2 = w2 / w0;
  const velocity = scale(sub(p1, p0), degree * ratio1);
  // The other D2 terms are parallel to the tangent. Omit them before projecting
  // into the normal plane to avoid cancellation at large weight ratios.
  // In a simple-knot spline the second extracted Bézier pole includes this fraction of p2.
  const p2Fraction = path.knots[degree + 1] < path.knots[degree + 2]
    ? (path.knots[degree + 1] - knots[0]) / (path.knots[degree + 2] - knots[0]) : 1;
  return { velocity, accelerationForFold: scale(sub(p2, p0), degree * (degree - 1) * ratio2 * p2Fraction) };
}

/** Sample every certified span in its authored parameter units, with one station at each shared join. */
export function sampleRationalRail(path: Curve, knots: readonly number[], intervals: number, tolerance: number): OpenRmfStation[] | undefined {
  const degree = path.degree, evaluate = curveEvaluator(path), evaluateD1 = curveD1Evaluator(path);
  const samples: OpenRmfStation[] = [];
  for (let span = 0; span + 1 < knots.length; span++) {
    const start = knots[span], end = knots[span + 1];
    const lastKnot = path.knots.lastIndexOf(end);
    const joinPole = span + 2 < knots.length && path.knots[lastKnot - (degree - 1)] === end ? lastKnot - degree : undefined;
    for (let i = span ? 1 : 0; i <= intervals; i++) {
      const parameter = i === intervals ? end : start + (end - start) * (i / intervals);
      const center = evaluate(parameter);
      const atJoin = i === intervals && joinPole !== undefined;
      // The general derivative evaluator refuses a knot of multiplicity equal to degree. Here the source
      // proof has matched the two one-sided velocities exactly, so use the original left endpoint.
      const d1 = atJoin ? { point: path.controlPoints[joinPole],
        derivative: scale(sub(path.controlPoints[joinPole], path.controlPoints[joinPole - 1]),
          degree * (path.weights[joinPole - 1] / path.weights[joinPole]) / (end - start)) }
        : evaluateD1(parameter);
      const speed = len(d1.derivative), previous = samples.at(-1);
      if (!(speed > 0 && Number.isFinite(speed) && dist(center, d1.point) <= tolerance / 32) ||
        (previous && (parameter <= previous.parameter || dist(center, previous.center) <= tolerance))) return;
      samples.push({ parameter, center, tangent: unit(d1.derivative) });
    }
  }
  return samples;
}
