// General free-curve display sampling. The output remains POLYLINE_APPROXIMATION.
import type { Curve, Point } from '../types.js';
import {
  extractPositiveBezierCoefficients, splitPositiveBezierPoles,
  type HomogeneousBezierPole, type PositiveBezierArithmetic,
} from '../nurbs/curves/positive-rational-bezier.js';
import { clamp } from '../core/vec3.js';

type Net = { domain: [number, number]; poles: HomogeneousBezierPole[]; roundingOperations: number };
const MAX_DEPTH = 16, MAX_POINTS = 16384;
const PARTITION_ROUNDOFF = 64 * Number.EPSILON;

/** No new evaluator/Model or geometry is created. All emitted points use the original D0. */
export function sampleHiddenLineCurve(
  curve: Curve, interval: [number, number], tolerance: number,
  evaluate: (parameter: number) => Point, start: Point, end: Point, label: string,
): Point[] {
  const fail = (detail: string): never => { throw new Error(`Curve ${label}: adaptive sampling ${detail}.`); };
  const require = (condition: unknown, detail: string): void => { if (!condition) fail(detail); };
  const finite = (value: number, detail: string): number => { require(Number.isFinite(value), detail); return value; };
  let inputScale = 1;
  for (let i = 0; i < curve.controlPoints.length; i++) for (let axis = 0; axis < 3; axis++) inputScale = Math.max(inputScale, Math.abs(curve.controlPoints[i][axis]));
  const points: Point[] = [start];
  let extractionOperations = 0;
  const trackedFinite = (value: number, detail: string): number => { extractionOperations++; return finite(value, detail); };
  const arithmetic: PositiveBezierArithmetic = {
    partitionTolerance: PARTITION_ROUNDOFF, finite: trackedFinite,
    product(left, right) {
      // Also cover the unwrapped small integer-ratio factors in the reused Bernstein product.
      extractionOperations += 2;
      const value = trackedFinite(left * right, 'homogeneous product overflow');
      require(left === 0 || right === 0 || value !== 0, 'homogeneous product underflow'); return value;
    },
    ratio(numerator, denominator) {
      require(denominator > 0, 'positive extraction denominator required');
      const value = trackedFinite(numerator / denominator, 'extraction ratio overflow');
      require(numerator === 0 || value !== 0, 'extraction ratio underflow'); return value;
    },
    check(condition, _category, detail) { require(condition, detail); },
    copyPoint(point) { return [...point] as Point; },
    validateGenerated(weight, point) { require(weight > 0 && Number.isFinite(weight) && point.every(Number.isFinite), 'positive finite local coefficients required'); },
  };
  const validateNet = (net: Net): void => {
    require(net.domain[0] < net.domain[1] && net.poles.length === curve.degree + 1, 'complete positive Bezier span required');
    require(net.poles.every(p => p.every(Number.isFinite) && p[3] > 0), 'finite positive homogeneous subdivision required');
  };
  const splitAt = (net: Net, parameter: number): [Net, Net] => {
    const [a, b] = net.domain;
    require(parameter > a && parameter < b, 'split has no represented interior parameter');
    const width = finite(b - a, 'native interval width overflow');
    const numerator = finite(parameter - a, 'native split numerator overflow');
    const alpha = finite(numerator / width, 'native split ratio overflow');
    const complement = finite(finite(b - parameter, 'native complement numerator overflow') / width, 'native complement ratio overflow');
    require(alpha > 0 && alpha < 1 && complement > 0 && complement < 1, 'split ratio has no represented interior value');
    const split = splitPositiveBezierPoles(net.poles, alpha, complement);
    // Five interval operations plus at most16 scalar operations per four-coordinate blend.
    const roundingOperations = net.roundingOperations + 5 + 16 * split.blends;
    const lower: Net = { domain: [a, parameter], poles: split.lower, roundingOperations };
    const upper: Net = { domain: [parameter, b], poles: split.upper, roundingOperations };
    validateNet(lower); validateNet(upper); return [lower, upper];
  };
  const distance = (p: Point, a: Point, b: Point): number => {
    const delta = b.map((x, i) => x - a[i]), length = Math.hypot(...delta);
    if (length === 0) return Math.hypot(...p.map((x, i) => x - a[i]));
    const unit = delta.map(x => x / length), projection = p.reduce((sum, x, i) => sum + (x - a[i]) * unit[i], 0);
    const along = clamp(projection, 0, length);
    return Math.hypot(...p.map((x, i) => x - (a[i] + along * unit[i])));
  };
  const hull = (net: Net, a: Point, b: Point): { deviation: number; uncertainty: number } => {
    const controls = net.poles.map(p => p.slice(0, 3).map(x => finite(x / p[3], 'local Cartesian projection overflow')) as Point);
    let maximumDeviation = -Infinity;
    for (let i = 0; i < controls.length; i++) maximumDeviation = Math.max(maximumDeviation, distance(controls[i], a, b));
    const deviation = finite(maximumDeviation, 'finite chord distance overflow');
    // Positive extraction/blends avoid denominator cancellation. This counts coefficient work on
    // this lineage plus a conservative degree-local D0/distance/projection operation envelope.
    // It is a floating display estimate, not directed interval or global binary64 certification.
    const operations = net.roundingOperations + 64 * (curve.degree + 1) ** 2 + 128 * (curve.degree + 1);
    const product = operations * Number.EPSILON;
    require(product < .5, 'arithmetic operation envelope unavailable');
    const gamma = product / (1 - product);
    let scale = inputScale;
    for (let i = 0; i < controls.length; i++) for (let axis = 0; axis < 3; axis++) scale = Math.max(scale, Math.abs(controls[i][axis]));
    for (let axis = 0; axis < 3; axis++) scale = Math.max(scale, Math.abs(a[axis]));
    for (let axis = 0; axis < 3; axis++) scale = Math.max(scale, Math.abs(b[axis]));
    let minimumWeight = Infinity;
    for (let i = 0; i < net.poles.length; i++) minimumWeight = Math.min(minimumWeight, net.poles[i][3]);
    const underflow = operations * Number.MIN_VALUE / (minimumWeight * (1 - gamma));
    const uncertainty = finite(Math.sqrt(3) * (2 * gamma / (1 - gamma) * scale + underflow), 'arithmetic uncertainty overflow');
    require(Math.max(Math.hypot(...controls[0].map((x, i) => x - a[i])), Math.hypot(...controls[controls.length - 1].map((x, i) => x - b[i]))) <= uncertainty, 'original native endpoints disagree with local coefficients');
    return { deviation, uncertainty };
  };
  const nativeAt = (parameter: number): Point => {
    const p = evaluate(parameter); require(p.length === 3 && p.every(Number.isFinite), 'original native evaluation is nonfinite'); return p;
  };
  const visit = (net: Net, a: Point, b: Point, depth: number): void => {
    const bound = hull(net, a, b);
    if (bound.deviation + bound.uncertainty <= tolerance) {
      if (points.length >= MAX_POINTS) fail('point budget exhausted');
      points.push(b); return;
    }
    if (depth >= MAX_DEPTH) fail('depth exhausted');
    const [lo, hi] = net.domain, leftRoot = Math.pow(net.poles[0][3], 1 / curve.degree), rightRoot = Math.pow(net.poles.at(-1)![3], 1 / curve.degree);
    // Equal endpoint homogeneous influences; every span/degree uses its own actual weights.
    const fraction = leftRoot / (leftRoot + rightRoot), width = finite(hi - lo, 'native interval width overflow');
    let mid = lo + width * fraction;
    if (!(mid > lo && mid < hi)) mid = lo + width / 2;
    require(mid > lo && mid < hi, 'split has no represented interior parameter');
    const [lower, upper] = splitAt(net, mid), point = nativeAt(mid);
    visit(lower, a, point, depth + 1); visit(upper, point, b, depth + 1);
  };
  const [t0, t1] = interval;
  for (let k = curve.degree; k < curve.controlPoints.length; k++) {
    const lo = curve.knots[k], hi = curve.knots[k + 1];
    if (!(hi > lo) || hi <= t0 || lo >= t1) continue;
    extractionOperations = 0;
    const extracted = extractPositiveBezierCoefficients(curve, k, k - curve.degree, arithmetic);
    let net: Net = { domain: [lo, hi], poles: extracted.controlOrigins.map(p => p.homogeneous), roundingOperations: extractionOperations };
    validateNet(net);
    if (t0 > net.domain[0]) net = splitAt(net, t0)[1];
    if (t1 < net.domain[1]) net = splitAt(net, t1)[0];
    const [a, b] = net.domain;
    // Keep the original eight parameter seeds and the original depth/point ceilings.
    for (let j = 0; j < 8; j++) {
      const next = j === 7 ? b : a + (b - a) * (j + 1) / 8;
      require(next > net.domain[0] && next <= net.domain[1], 'seed has no represented positive interval');
      let seed: Net;
      if (next === net.domain[1]) seed = net;
      else { const pair = splitAt(net, next); seed = pair[0]; net = pair[1]; }
      const point = next === t1 ? end : nativeAt(next);
      visit(seed, points[points.length - 1], point, 0);
    }
  }
  require(points.length > 1 && points[points.length - 1] === end, 'complete original interval was not sampled');
  return points;
}
