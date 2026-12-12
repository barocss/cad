// Hermite height fit for a planar-face corner with normals in a common hemisphere.
import { bsplineBasisDers, clampedUniformKnots, solveSpdSystem } from '../brep/freeform-surface-utils.js';
import { curveDomain, evaluateCurve, validateSurface } from '../core/math.js';
import { add, cross, dot, scale, sub, unit } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';

interface Boundary {
  readonly curve: Curve;
  readonly adjFaceNormal: (p: Point) => Point;
}

type Term = readonly [pole: number, coefficient: number];

interface HeightGraphSample {
  readonly x: number;
  readonly y: number;
  readonly height: number;
  readonly slopeX: number;
  readonly slopeY: number;
}

function sampleInterval(samples: readonly HeightGraphSample[], key: 'x' | 'y'): [number, number] {
  let low = Infinity, high = -Infinity;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i][key];
    if (v < low) low = v;
    if (v > high) high = v;
  }
  const span = high - low;
  return [low - 0.025 * span, 1.05 * span];
}

function blendedBoundaryKnots(
  samples: readonly HeightGraphSample[],
  key: 'x' | 'y',
  low: number,
  span: number,
  count: number,
  degree: number,
): number[] {
  const values = samples.map(p => (p[key] - low) / span).sort((a, b) => a - b);
  const knots = clampedUniformKnots(count, degree);
  for (let i = degree + 1; i < count; i++) {
    const q = knots[i], rank = q * (values.length - 1), j = Math.floor(rank);
    const quantile = values[j] + (rank - j) * (values[j + 1] - values[j]);
    knots[i] = (q + quantile) / 2;
  }
  return knots;
}

function addWeightedEquation(
  matrix: Float64Array,
  rhs: Float64Array,
  total: number,
  terms: readonly Term[],
  weight: number,
  value: number,
): void {
  for (const [i, a] of terms) {
    rhs[i] += weight * a * value;
    for (const [j, b] of terms) matrix[i * total + j] += weight * a * b;
  }
}

function basisDerivativeRow(
  knotsU: readonly number[],
  knotsV: readonly number[],
  degree: number,
  count: number,
  u: number,
  v: number,
  du: number,
  dv: number,
): Term[] {
  const bu = bsplineBasisDers(knotsU, degree, count, u, du);
  const bv = bsplineBasisDers(knotsV, degree, count, v, dv);
  const terms: Term[] = [];
  for (let i = 0; i <= degree; i++) {
    for (let j = 0; j <= degree; j++) {
      const pole = (bu.span - degree + i) * count + bv.span - degree + j;
      terms.push([pole, bu.ders[du][i] * bv.ders[dv][j]]);
    }
  }
  return terms;
}

/**
 * The cylinder arcs and planar trims have positive outward normal components along the
 * bisector. Keep their two planar coordinates affine across the carrier and fit only the height.
 * The exact shared edges trim the resulting surface inside its rectangular parameter domain.
 */
export function fitCornerHeightGraph(
  id: string, edges: readonly Boundary[], normal: Point, count: number,
  { positionWeight = 1, fairnessWeight = 1e-5 }: { positionWeight?: number; fairnessWeight?: number } = {},
): { surface: Surface; parametersOf: (point: Point) => readonly [number, number] } {
  const degree = 3;
  const origin = edges[0].curve.controlPoints[0];
  const chord = sub(edges[0].curve.controlPoints.at(-1)!, origin);
  const x = unit(sub(chord, scale(normal, dot(chord, normal))));
  const y = cross(normal, x);
  const samples = edges.flatMap(({ curve, adjFaceNormal }) => {
    const [start, end] = curveDomain(curve);
    return Array.from({ length: 61 }, (_, i) => {
      const point = evaluateCurve(curve, start + (end - start) * i / 60);
      const offset = sub(point, origin), adjacent = adjFaceNormal(point);
      const nz = dot(adjacent, normal);
      return {
        x: dot(offset, x), y: dot(offset, y), height: dot(offset, normal),
        slopeX: -dot(adjacent, x) / nz, slopeY: -dot(adjacent, y) / nz,
      };
    });
  });
  const [xMin, width] = sampleInterval(samples, 'x');
  const [yMin, height] = sampleInterval(samples, 'y');

  // Allocate more resolution where boundary data cluster. Blending each empirical quantile with
  // its uniform station keeps spans positive even when multiple projected samples coincide.
  const knotsU = blendedBoundaryKnots(samples, 'x', xMin, width, count, degree);
  const knotsV = blendedBoundaryKnots(samples, 'y', yMin, height, count, degree);

  const total = count * count;
  const matrix = new Float64Array(total * total), rhs = new Float64Array(total);

  // Compare position and derivative errors in length units over one knot span.
  const slopeWeight = 1 / (count - degree) ** 2;
  for (const p of samples) {
    const u = (p.x - xMin) / width, v = (p.y - yMin) / height;
    addWeightedEquation(matrix, rhs, total, basisDerivativeRow(knotsU, knotsV, degree, count, u, v, 0, 0), positionWeight, p.height);
    addWeightedEquation(matrix, rhs, total, basisDerivativeRow(knotsU, knotsV, degree, count, u, v, 1, 0), slopeWeight, p.slopeX * width);
    addWeightedEquation(matrix, rhs, total, basisDerivativeRow(knotsU, knotsV, degree, count, u, v, 0, 1), slopeWeight, p.slopeY * height);
  }
  // Resolve the interior and carrier extension by minimizing second differences of the heights.
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < count; j++) {
      const k = i * count + j;
      if (i > 0 && i + 1 < count) addWeightedEquation(matrix, rhs, total, [[k - count, 1], [k, -2], [k + count, 1]], fairnessWeight, 0);
      if (j > 0 && j + 1 < count) addWeightedEquation(matrix, rhs, total, [[k - 1, 1], [k, -2], [k + 1, 1]], fairnessWeight, 0);
    }
  }

  const heights = solveSpdSystem(matrix, rhs, total);
  const greville = (knots: readonly number[], i: number) => (knots[i + 1] + knots[i + 2] + knots[i + 3]) / degree;
  const controlPoints = Array.from({ length: count }, (_, i) => Array.from({ length: count }, (_, j) =>
    add(origin, add(scale(x, xMin + width * greville(knotsU, i)),
      add(scale(y, yMin + height * greville(knotsV, j)), scale(normal, heights[i * count + j]))))));
  const surface: Surface = {
    id, kind: 'surface', degreeU: degree, degreeV: degree, knotsU, knotsV,
    controlPoints, weights: controlPoints.map(r => r.map(() => 1)),
  };
  validateSurface(surface);
  // Projection along the chart normal leaves the planar coordinates unchanged.
  const parametersOf = (point: Point): readonly [number, number] => {
    const offset = sub(point, origin);
    return [(dot(offset, x) - xMin) / width, (dot(offset, y) - yMin) / height];
  };
  return { surface, parametersOf };
}
