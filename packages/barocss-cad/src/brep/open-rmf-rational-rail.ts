import { curveD1Evaluator } from '../core/derivatives.js';
import { curveEvaluator } from '../core/math.js';
import { dist, len, scale, sub, unit } from '../core/vec3.js';
import type { Curve, Point } from '../types.js';

export type OpenRmfStation = { parameter: number; center: Point; tangent: Point };

export function hasRationalBezierSpans(path: Curve, knots: readonly number[]): boolean {
  if ((knots.length !== 2 && knots.length !== 3) || path.controlPoints.length !== 3 * (knots.length - 1) + 1
    || path.weights.length !== path.controlPoints.length || path.weights.some(weight => !Number.isFinite(weight) || weight <= 0)) return false;
  const start = knots[0], end = knots[knots.length - 1];
  const internal = knots.length === 3 ? [knots[1], knots[1], knots[1]] : [];
  const expected = [start, start, start, start, ...internal, end, end, end, end];
  return path.knots.length === expected.length && path.knots.every((knot, i) => knot === expected[i]);
}

/** Quotient velocity and the second-derivative term needed for normal curvature at the start. */
export function rationalRailStart(path: Curve): { velocity: Point; accelerationForFold: Point } {
  const [p0, p1, p2] = path.controlPoints;
  const [w0, w1, w2] = path.weights;
  const ratio1 = w1 / w0, ratio2 = w2 / w0;
  const velocity = scale(sub(p1, p0), 3 * ratio1);
  // The other D2 terms are parallel to the tangent. Omit them before projecting
  // into the normal plane to avoid cancellation at large weight ratios.
  return { velocity, accelerationForFold: scale(sub(p2, p0), 6 * ratio2) };
}

/** Sample every certified span in its authored parameter units, with one station at the shared join. */
export function sampleRationalRail(path: Curve, knots: readonly number[], intervals: number, tolerance: number): OpenRmfStation[] | undefined {
  const evaluate = curveEvaluator(path), evaluateD1 = curveD1Evaluator(path);
  const samples: OpenRmfStation[] = [];
  for (let span = 0; span + 1 < knots.length; span++) {
    const start = knots[span], end = knots[span + 1];
    for (let i = span ? 1 : 0; i <= intervals; i++) {
      const parameter = i === intervals ? end : start + (end - start) * (i / intervals);
      const center = evaluate(parameter), atJoin = i === intervals && span === 0 && knots.length === 3;
      // The general derivative evaluator refuses a knot of multiplicity three. Here the source
      // proof has matched the two one-sided velocities exactly, so use the original left endpoint.
      const d1 = atJoin ? { point: path.controlPoints[3],
        derivative: scale(sub(path.controlPoints[3], path.controlPoints[2]), 3 * (path.weights[2] / path.weights[3]) / (end - start)) }
        : evaluateD1(parameter);
      const speed = len(d1.derivative), previous = samples.at(-1);
      if (!(speed > 0 && Number.isFinite(speed) && dist(center, d1.point) <= tolerance / 32) ||
        (previous && (parameter <= previous.parameter || dist(center, previous.center) <= tolerance))) return;
      samples.push({ parameter, center, tangent: unit(d1.derivative) });
    }
  }
  return samples;
}
