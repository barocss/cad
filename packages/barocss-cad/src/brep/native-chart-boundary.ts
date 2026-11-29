import { curveDomain, surfaceDomain } from '../core/math.js';
import { len, sub } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';
import { affinePlaneBinding } from './affine-plane-binding.js';

/** Compare the complete rational coefficients, allowing only reconstruction roundoff and edge reversal. */
export function circularBoundaryDirection(edge: Curve, boundary: Curve, roundoff: number): 1 | -1 | undefined {
  if (edge.degree !== 2 || boundary.degree !== 2 || edge.knots.length !== boundary.knots.length
    || edge.controlPoints.length !== boundary.controlPoints.length || edge.weights.length !== boundary.weights.length) return;
  const [a, b] = curveDomain(edge), [c, d] = curveDomain(boundary);
  if (!(a < b && c < d) || edge.weights.some(w => !(w > 0)) || boundary.weights.some(w => !(w > 0))) return;
  const same = (reverse: boolean) => edge.knots.every((knot, i) => {
    const j = reverse ? boundary.knots.length - 1 - i : i;
    const at = (boundary.knots[j] - c) / (d - c);
    return Math.abs((knot - a) / (b - a) - (reverse ? 1 - at : at)) <= 64 * Number.EPSILON;
  }) && edge.weights.every((weight, i) => {
    const j = reverse ? edge.weights.length - 1 - i : i, first = reverse ? boundary.weights.at(-1)! : boundary.weights[0];
    return Math.abs(weight / edge.weights[0] - boundary.weights[j] / first) <= 64 * Number.EPSILON
      && len(sub(edge.controlPoints[i], boundary.controlPoints[j])) <= roundoff;
  });
  const forward = same(false), reversed = same(true);
  if (forward !== reversed) return forward ? 1 : -1;
}

export interface ChartCurve { curve: Curve; fixed: number; domain: readonly [number, number]; varying: 'u' | 'v' }

export function clampedBoundaries(surface: Surface): ChartCurve[] {
  const { u, v } = surfaceDomain(surface), boundaries: ChartCurve[] = [], grid = surface.controlPoints;
  const boundary = (degree: number, knots: number[], controlPoints: Point[], weights: number[], fixed: number,
    domain: readonly [number, number], varying: 'u' | 'v') => {
    boundaries.push({ curve: { kind: 'curve', id: 'boundary', degree, knots, controlPoints, weights }, fixed, domain, varying });
  };
  for (const end of [0, 1]) {
    const row = end ? grid.length - 1 : 0, col = end ? grid[0].length - 1 : 0;
    const clamped = (knots: number[], degree: number, at: number) =>
      (end ? knots.slice(-degree - 1) : knots.slice(0, degree + 1)).every(knot => knot === at);
    if (clamped(surface.knotsU, surface.degreeU, u[end]))
      boundary(surface.degreeV, surface.knotsV, grid[row], surface.weights[row], u[end], v, 'v');
    if (clamped(surface.knotsV, surface.degreeV, v[end]))
      boundary(surface.degreeU, surface.knotsU, grid.map(row => row[col]), surface.weights.map(row => row[col]), v[end], u, 'u');
  }
  return boundaries;
}

export function chartBinding(edge: Curve, { fixed, domain, varying }: ChartCurve, direction: 1 | -1): Curve {
  const [a, b] = curveDomain(edge), range = direction === 1 ? domain : [domain[1], domain[0]];
  const point = (at: number): Point => varying === 'u' ? [at, fixed, 0] : [fixed, at, 0];
  return { kind: 'curve', id: 'pcurve', degree: 1, knots: [a, a, b, b],
    controlPoints: [point(range[0]), point(range[1])], weights: [1, 1] };
}

/** A whole circular boundary of a clamped chart. No inverse map, sampled fit or interior isocurve is admitted. */
export function circularChartBinding(edge: Curve, surface: Surface, roundoff: number): Curve | undefined {
  const matches = clampedBoundaries(surface).flatMap(chart => {
    const direction = circularBoundaryDirection(edge, chart.curve, roundoff);
    return direction ? [chartBinding(edge, chart, direction)] : [];
  });
  if (matches.length === 1) return matches[0];
}

/** A complete linear edge, in either direction, agrees coefficient by coefficient. */
export function rulingDirection(edge: Curve, poles: readonly Point[], roundoff: number): 1 | -1 | undefined {
  if (edge.degree !== 1 || edge.controlPoints.length !== 2 || edge.weights.length !== 2
    || edge.weights[0] !== edge.weights[1] || edge.knots.length !== 4 || poles.length !== 2) return;
  const [start, end] = curveDomain(edge);
  if (!(start < end) || edge.knots[0] !== start || edge.knots[1] !== start || edge.knots[2] !== end || edge.knots[3] !== end) return;
  const forward = edge.controlPoints.every((point, i) => len(sub(point, poles[i])) <= roundoff);
  const reverse = edge.controlPoints.every((point, i) => len(sub(point, poles[1 - i])) <= roundoff);
  if (forward !== reverse) return forward ? 1 : -1;
}

/** Bind only a whole boundary ruling of a rational cylinder chart; no projection or fitting. */
export function cylinderRulingBinding(edge: Curve, surface: Surface, roundoff: number): Curve | undefined {
  if (surface.degreeU !== 2 || surface.degreeV !== 1 || surface.knotsV.length !== 4
    || surface.controlPoints.some(row => row.length !== 2)) return;
  const { u, v } = surfaceDomain(surface), matches: Curve[] = [], [start, end] = curveDomain(edge);
  if (!surface.knotsU.slice(0, 3).every(knot => knot === u[0]) || !surface.knotsU.slice(-3).every(knot => knot === u[1])
    || surface.knotsV[0] !== v[0] || surface.knotsV[1] !== v[0] || surface.knotsV[2] !== v[1] || surface.knotsV[3] !== v[1]) return;
  for (const side of [0, 1]) {
    const row = side ? surface.controlPoints.length - 1 : 0, weights = surface.weights[row];
    if (weights.length !== 2 || weights[0] !== weights[1]) continue;
    const direction = rulingDirection(edge, surface.controlPoints[row], roundoff);
    if (direction === undefined) continue;
    const range = direction === 1 ? v : [v[1], v[0]];
    matches.push({ kind: 'curve', id: 'pcurve', degree: 1, knots: [start, start, end, end],
      controlPoints: [[u[side], range[0], 0], [u[side], range[1], 0]], weights: [1, 1] });
  }
  if (matches.length === 1) return matches[0];
}

export function nativeRulingMatches(edge: Curve, surface: Surface, binding: Curve | null, roundoff: number): boolean {
  if (!binding) return false;
  const expected = cylinderRulingBinding(edge, surface, roundoff) ?? planarRulingBinding(edge, surface, roundoff);
  return expected !== undefined && binding.degree === 1 && binding.controlPoints.length === 2
    && binding.weights.length === 2 && binding.weights[0] === binding.weights[1]
    && binding.knots.length === expected.knots.length && binding.knots.every((k, i) => k === expected.knots[i])
    && binding.controlPoints.every((point, i) => len(sub(point, expected.controlPoints[i])) <= 512 * Number.EPSILON);
}

/** A whole inherited line in an affine planar chart. Solve its coefficients, without fitting a curve. */
export function planarRulingBinding(edge: Curve, surface: Surface, roundoff: number): Curve | undefined {
  if (rulingDirection(edge, edge.controlPoints, roundoff) !== 1
    || surface.degreeU !== 1 || surface.degreeV !== 1 || surface.controlPoints.length !== 2
    || surface.controlPoints.some(row => row.length !== 2)
    || surface.weights.some(row => row.some(weight => weight !== surface.weights[0][0]))) return;
  const { u, v } = surfaceDomain(surface);
  if (surface.knotsU.length !== 4 || surface.knotsV.length !== 4
    || !surface.knotsU.every((k, i) => k === u[i < 2 ? 0 : 1])
    || !surface.knotsV.every((k, i) => k === v[i < 2 ? 0 : 1])) return;
  return affinePlaneBinding(edge, surface, roundoff);
}
