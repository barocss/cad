import { curveD1Evaluator } from '../core/derivatives.js';
import { curveEvaluator } from '../core/math.js';
import { dist, len, scale, sub, unit } from '../core/vec3.js';
import type { Curve, Point } from '../types.js';

export type OpenRmfStation = { parameter: number; center: Point; tangent: Point };

/** Admit five entries for a double and triple on three spans, or two doubles and a simple on four spans. */
export function hasSupportedMultiSpanInterior(knots: readonly number[], interior: readonly number[]): boolean {
  if (knots.length < 4 || knots.length > 5) return false;
  const adjacentRepeated = knots.length === 4 && interior.length === 5
    && interior[1] === knots[1] && interior[3] === knots[2];
  const twoDoubles = knots.length === 5 && interior.length === 5
    && interior.every((knot, i) => knot !== interior[i + 2]);
  if (interior.length > 4 && !adjacentRepeated && !twoDoubles) return false;
  const joins = [...new Set(interior)];
  return joins.length === knots.length - 2 && joins.every((knot, i) => knot === knots[i + 1])
    && interior.every((knot, i) => i === 0 || knot >= interior[i - 1]);
}

export function hasSupportedRationalKnots(path: Curve, knots: readonly number[]): boolean {
  const poleCount = path.controlPoints.length;
  if (knots.length < 2 || knots.length > 5 || path.knots.length !== poleCount + 4
    || path.weights.length !== poleCount || path.weights.some(weight => !Number.isFinite(weight) || weight <= 0)) return false;
  const start = knots[0], end = knots[knots.length - 1], interior = path.knots.slice(4, -4);
  if (knots.length === 2 && poleCount !== 4) return false;
  if (knots.length === 3 && (interior.length < 1 || interior.length > 3 || interior.some(knot => knot !== knots[1]))) return false;
  if (knots.length >= 4 && !hasSupportedMultiSpanInterior(knots, interior)) return false;
  const expected = [start, start, start, start, ...interior, end, end, end, end];
  return path.knots.length === expected.length && path.knots.every((knot, i) => knot === expected[i]);
}

/** Quotient velocity and the second-derivative term needed for normal curvature at the start. */
export function rationalRailStart(path: Curve, knots: readonly number[]): { velocity: Point; accelerationForFold: Point } {
  const [p0, p1, p2] = path.controlPoints;
  const [w0, w1, w2] = path.weights;
  const ratio1 = w1 / w0, ratio2 = w2 / w0;
  const velocity = scale(sub(p1, p0), 3 * ratio1);
  // The other D2 terms are parallel to the tangent. Omit them before projecting
  // into the normal plane to avoid cancellation at large weight ratios.
  // In a simple-knot spline the second extracted Bézier pole includes this fraction of p2.
  const p2Fraction = path.knots[4] < path.knots[5] ? (path.knots[4] - knots[0]) / (path.knots[5] - knots[0]) : 1;
  return { velocity, accelerationForFold: scale(sub(p2, p0), 6 * ratio2 * p2Fraction) };
}

/** Sample every certified span in its authored parameter units, with one station at the shared join. */
export function sampleRationalRail(path: Curve, knots: readonly number[], intervals: number, tolerance: number): OpenRmfStation[] | undefined {
  const evaluate = curveEvaluator(path), evaluateD1 = curveD1Evaluator(path);
  const samples: OpenRmfStation[] = [];
  for (let span = 0; span + 1 < knots.length; span++) {
    const start = knots[span], end = knots[span + 1];
    const lastKnot = path.knots.lastIndexOf(end);
    const triplePole = span + 2 < knots.length && path.knots[lastKnot - 2] === end ? lastKnot - 3 : undefined;
    for (let i = span ? 1 : 0; i <= intervals; i++) {
      const parameter = i === intervals ? end : start + (end - start) * (i / intervals);
      const center = evaluate(parameter);
      const atJoin = i === intervals && triplePole !== undefined;
      // The general derivative evaluator refuses a knot of multiplicity three. Here the source
      // proof has matched the two one-sided velocities exactly, so use the original left endpoint.
      const d1 = atJoin ? { point: path.controlPoints[triplePole],
        derivative: scale(sub(path.controlPoints[triplePole], path.controlPoints[triplePole - 1]),
          3 * (path.weights[triplePole - 1] / path.weights[triplePole]) / (end - start)) }
        : evaluateD1(parameter);
      const speed = len(d1.derivative), previous = samples.at(-1);
      if (!(speed > 0 && Number.isFinite(speed) && dist(center, d1.point) <= tolerance / 32) ||
        (previous && (parameter <= previous.parameter || dist(center, previous.center) <= tolerance))) return;
      samples.push({ parameter, center, tangent: unit(d1.derivative) });
    }
  }
  return samples;
}
