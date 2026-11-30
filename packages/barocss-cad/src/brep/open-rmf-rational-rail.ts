import { curveD1Evaluator } from '../core/derivatives.js';
import { curveDomain, curveEvaluator } from '../core/math.js';
import { dist, len, scale, sub, unit } from '../core/vec3.js';
import type { Curve, Point } from '../types.js';

export type OpenRmfStation = { parameter: number; center: Point; tangent: Point };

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

/** Sample one certified rational span at its authored knot parameters. */
export function sampleRationalRail(path: Curve, intervals: number, tolerance: number): OpenRmfStation[] | undefined {
  const evaluate = curveEvaluator(path), evaluateD1 = curveD1Evaluator(path);
  const [start, end] = curveDomain(path);
  const samples: OpenRmfStation[] = [];
  for (let i = 0; i <= intervals; i++) {
    const parameter = i === intervals ? end : start + (end - start) * (i / intervals);
    const center = evaluate(parameter), d1 = evaluateD1(parameter);
    const speed = len(d1.derivative), previous = samples.at(-1);
    if (!(speed > 0 && Number.isFinite(speed) && dist(center, d1.point) <= tolerance / 32) ||
      (previous && (parameter <= previous.parameter || dist(center, previous.center) <= tolerance))) return;
    samples.push({ parameter, center, tangent: unit(d1.derivative) });
  }
  return samples;
}
