import { curveDomain } from '../core/math.js';
import { dist } from '../core/vec3.js';
import { curveReversed } from '../nurbs/curves/curve-segment.js';
import { geometryScaleMM } from '../numeric-policy.js';
import type { Curve } from '../types.js';
import { parameterizeQuadraticTrim, type ChartAxis } from './native-quadratic-chart.js';

export { isoCurve } from './native-quadratic-chart.js';

function hasQuadraticSpans(curve: Curve): boolean {
  if (curve.degree !== 2 || (curve.controlPoints.length !== 3 && curve.controlPoints.length !== 5)
    || curve.knots.length !== curve.controlPoints.length + 3 || curve.weights.length !== curve.controlPoints.length
    || !curve.weights.every(w => w > 0 && Number.isFinite(w))) return false;
  const [lo, hi] = curveDomain(curve);
  if (!(lo < hi) || !curve.knots.slice(0, 3).every(k => k === lo) || !curve.knots.slice(-3).every(k => k === hi)) return false;
  return curve.controlPoints.length === 3 || (lo < curve.knots[3] && curve.knots[3] === curve.knots[4] && curve.knots[4] < hi);
}

/** Positive normalized bases bound the position difference over the complete parameter interval. */
function withinCoefficientAllowance(actual: Curve, expected: Curve, from: number, to: number, allowance: number): boolean {
  if (actual.controlPoints.length !== expected.controlPoints.length
    || !actual.knots.every((k, i) => (k - from) / (to - from) === expected.knots[i])) return false;
  let poleGap = 0, weightError = 0, radius = 0;
  for (let i = 0; i < expected.controlPoints.length; i++) {
    poleGap = Math.max(poleGap, dist(actual.controlPoints[i], expected.controlPoints[i]));
    const actualWeight = actual.weights[i] / actual.weights[0], expectedWeight = expected.weights[i] / expected.weights[0];
    weightError = Math.max(weightError, Math.abs(actualWeight / expectedWeight - 1));
    radius = Math.max(radius, dist(expected.controlPoints[0], expected.controlPoints[i]));
  }
  const rounding = 256 * Number.EPSILON * Math.max(1, radius, geometryScaleMM(actual.controlPoints), geometryScaleMM(expected.controlPoints));
  return weightError < 1 && poleGap + 2 * weightError * radius / (1 - weightError) + rounding <= allowance;
}

/** Bind the actual edge to a complete source isocurve span without modifying the edge. */
export function bindQuarterCutIsoBoundary(
  actual: Curve, iso: Curve, varying: ChartAxis, fixed: number, [lo, hi]: readonly [number, number], allowance: number,
): Curve | undefined {
  const [min, max] = curveDomain(iso), [from, to] = curveDomain(actual);
  if (!hasQuadraticSpans(actual) || !hasQuadraticSpans(iso) || !(lo < hi && lo >= min && hi <= max)) return;
  const { edge, uv } = parameterizeQuadraticTrim(iso, varying, fixed, lo, hi, actual.id);
  if (!hasQuadraticSpans(edge)) return;
  const forward = withinCoefficientAllowance(actual, edge, from, to, allowance);
  const reversed = withinCoefficientAllowance(actual, curveReversed(edge), from, to, allowance);
  if (forward === reversed) return;
  const binding = forward ? uv : curveReversed(uv);
  return { ...binding, knots: binding.knots.map(k => k === 0 ? from : k === 1 ? to : from + (to - from) * k) };
}
