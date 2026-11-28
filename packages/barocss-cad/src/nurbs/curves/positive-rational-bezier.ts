// Coefficient-only positive rational Bezier arithmetic. No Model/DTO/compiler/evaluator dependency.
import type { Curve, Point } from '../../types.js';
export type HomogeneousBezierPole = [number, number, number, number];
export interface PositiveBezierArithmetic {
  finite(value: number, detail: string): number;
  product(left: number, right: number): number;
  ratio(numerator: number, denominator: number): number;
  check(condition: boolean, category: 'representability' | 'native', detail: string): void;
  copyPoint(point: Point): Point;
  validateGenerated(weight: number, point: Point): void;
  readonly partitionTolerance: number;
}
export interface PositiveBezierExtractionLevel { degree: number; basisIndices: number[]; coefficientMatrix: number[][]; columnSums: number[]; maximumPartitionResidual: number }
export interface PositiveBezierCoefficientSpan {
  index: number; knotSpanIndex: number; domain: [number, number]; activePoleIndices: number[]; activeKnotIndices: number[];
  originalActiveControlPoints: Point[]; originalActiveWeights: number[]; levels: PositiveBezierExtractionLevel[];
  coefficientMatrix: number[][]; rowSums: number[]; columnSums: number[]; maximumPartitionResidual: number;
  controlOrigins: { bezierPoleIndex: number; origin: 'original-copy' | 'generated-arithmetic'; originalPoleIndex: number | null; coefficients: number[]; homogeneous: HomogeneousBezierPole }[];
  controlPoints: Point[]; weights: number[];
}
/** The original homogeneous insertion blend; arithmetic order is shared by native insertion and subdivision. */
export function blendPositiveHomogeneous(left: HomogeneousBezierPole, right: HomogeneousBezierPole, alpha: number): HomogeneousBezierPole {
  return right.map((value, axis) => alpha * value + (1 - alpha) * left[axis]) as HomogeneousBezierPole;
}
/** Degree-local de Casteljau; caller owns positive-weight/parameter/capacity checks. */
export function splitPositiveBezierPoles(poles: readonly HomogeneousBezierPole[], alpha: number, complement?: number): { lower: HomogeneousBezierPole[]; upper: HomogeneousBezierPole[]; blends: number } {
  let row = poles.map(p => [...p] as HomogeneousBezierPole), blends = 0;
  const lower = [row[0]], upper = [row[row.length - 1]];
  while (row.length > 1) {
    row = row.slice(1).map((right, i) => {
      blends++;
      // Native insertion keeps its original expression. The sampling caller supplies both
      // endpoint-distance ratios, avoiding cancellation in1-alpha near either endpoint.
      return complement === undefined ? blendPositiveHomogeneous(row[i], right, alpha)
        : right.map((value, axis) => alpha * value + complement * row[i][axis]) as HomogeneousBezierPole;
    });
    lower.push(row[0]); upper.push(row[row.length - 1]);
  }
  return { lower, upper: upper.reverse(), blends };
}
/** Multiply Bernstein degree d-1 coefficients by a linear factor given at both span endpoints. */
function linearProduct(q: number[], left: number, right: number, degree: number, ops: PositiveBezierArithmetic): number[] {
  const { product, finite, check } = ops;
  return Array.from({ length: degree + 1 }, (_, j) => {
    const first = j < q.length ? product(product(left, (degree - j) / degree), q[j]) : 0;
    const second = j > 0 ? product(product(right, j / degree), q[j - 1]) : 0;
    const value = finite(first + second, 'Bernstein coefficient sum overflow');
    check(value >= 0, 'representability', 'negative Bernstein coefficient');
    return value;
  });
}
function extractionLevel(degree: number, basisIndices: number[], coefficientMatrix: number[][], ops: PositiveBezierArithmetic): PositiveBezierExtractionLevel {
  const { finite, check, partitionTolerance } = ops;
  const columnSums = Array.from({ length: degree + 1 }, (_, column) =>
    coefficientMatrix.reduce((sum, row) => finite(sum + row[column], 'partition sum overflow'), 0));
  const maximumPartitionResidual = Math.max(...columnSums.map(value => Math.abs(finite(value - 1, 'partition residual overflow'))));
  check(maximumPartitionResidual <= partitionTolerance, 'representability', 'local Bernstein partition residual exceeds64epsilon');
  return { degree, basisIndices, coefficientMatrix, columnSums, maximumPartitionResidual };
}
/** Analytic local basis extraction. No original Curve refinement or point fitting occurs here. */
export function extractPositiveBezierCoefficients(original: Curve, knotSpanIndex: number, index: number, ops: PositiveBezierArithmetic): PositiveBezierCoefficientSpan {
  const { finite, product, ratio, check, copyPoint } = ops;
  const p = original.degree, a = original.knots[knotSpanIndex], b = original.knots[knotSpanIndex + 1];
  const domain: [number, number] = [a, b];
  const levels = [extractionLevel(0, [knotSpanIndex], [[1]], ops)];
  for (let degree = 1; degree <= p; degree++) {
    const previous = levels[degree - 1], basisIndices = Array.from({ length: degree + 1 }, (_, i) => knotSpanIndex - degree + i);
    const coefficientMatrix = basisIndices.map(basisIndex => {
      const contributions: number[][] = [];
      for (const side of [0, 1]) {
        const previousRow = previous.basisIndices.indexOf(basisIndex + side);
        if (previousRow < 0) continue;
        const start = original.knots[basisIndex + side], end = original.knots[basisIndex + degree + side];
        const denominator = finite(end - start, 'knot-ratio denominator overflow');
        check(denominator >= 0, 'representability', 'negative knot-ratio denominator');
        if (denominator === 0) {
          check(end === start, 'representability', 'nonzero knot-ratio denominator collapsed');
          continue;
        }
        const left = finite(side === 0 ? a - start : end - a, 'left knot-ratio numerator overflow');
        const right = finite(side === 0 ? b - start : end - b, 'right knot-ratio numerator overflow');
        check(left >= 0 && right >= 0, 'representability', 'negative active knot-ratio numerator');
        contributions.push(linearProduct(previous.coefficientMatrix[previousRow], ratio(left, denominator), ratio(right, denominator), degree, ops));
      }
      return Array.from({ length: degree + 1 }, (_, j) =>
        contributions.reduce((sum, row) => finite(sum + row[j], 'native knot-ratio contribution sum overflow'), 0));
    });
    levels.push(extractionLevel(degree, basisIndices, coefficientMatrix, ops));
  }
  const final = levels[p], activePoleIndices = final.basisIndices;
  const coefficientMatrix = final.coefficientMatrix;
  const originalActiveControlPoints = activePoleIndices.map(i => original.controlPoints[i]);
  const originalActiveWeights = activePoleIndices.map(i => original.weights[i]);
  const controlPoints: Point[] = [], weights: number[] = [];
  const controlOrigins: PositiveBezierCoefficientSpan['controlOrigins'] = [];
  for (let column = 0; column <= p; column++) {
    const coefficients = coefficientMatrix.map(row => row[column]);
    const copyIndex = coefficients.findIndex((value, i) => value === 1 && coefficients.every((other, j) => j === i || other === 0));
    let homogeneous: [number, number, number, number], control: Point, weight: number;
    if (copyIndex >= 0) {
      control = copyPoint(originalActiveControlPoints[copyIndex]); weight = originalActiveWeights[copyIndex];
      homogeneous = [...control.map(value => product(value, weight)), weight] as [number, number, number, number];
    } else {
      homogeneous = [0, 0, 0, 0];
      for (let row = 0; row <= p; row++) {
        const factor = product(coefficients[row], originalActiveWeights[row]);
        for (let axis = 0; axis < 3; axis++) homogeneous[axis] = finite(homogeneous[axis]
          + product(factor, originalActiveControlPoints[row][axis]), 'homogeneous coordinate sum overflow');
        homogeneous[3] = finite(homogeneous[3] + factor, 'homogeneous weight sum overflow');
      }
      weight = homogeneous[3];
      check(weight > 0, 'representability', 'positive generated homogeneous weight required');
      control = homogeneous.slice(0, 3).map(value => {
        const projected = finite(value / weight, 'homogeneous projection overflow');
        check(value === 0 || projected !== 0, 'representability', 'nonzero homogeneous projection underflow');
        return projected;
      }) as Point;
    }
    ops.validateGenerated(weight, control);
    controlPoints.push(control); weights.push(weight);
    controlOrigins.push({ bezierPoleIndex: column, origin: copyIndex >= 0 ? 'original-copy' : 'generated-arithmetic',
      originalPoleIndex: copyIndex >= 0 ? activePoleIndices[copyIndex] : null, coefficients, homogeneous });
  }
  return { index, knotSpanIndex, domain, activePoleIndices,
    activeKnotIndices: Array.from({ length: 2 * p + 2 }, (_, i) => knotSpanIndex - p + i),
    originalActiveControlPoints, originalActiveWeights, levels, coefficientMatrix,
    rowSums: coefficientMatrix.map(row => row.reduce((sum, value) => finite(sum + value, 'matrix row sum overflow'), 0)),
    columnSums: final.columnSums, maximumPartitionResidual: Math.max(...levels.map(level => level.maximumPartitionResidual)),
    controlOrigins, controlPoints, weights };
}
