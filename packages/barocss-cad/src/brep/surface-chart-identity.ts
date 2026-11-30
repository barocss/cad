import type { Surface } from '../types.js';

/** Compare native parameterization independently of IDs and face orientation. */
export function sameSurfaceChart(a: Surface, b: Surface): boolean {
  const equal = (left: readonly number[], right: readonly number[]) =>
    left.length === right.length && left.every((value, i) => value === right[i]);
  return a.degreeU === b.degreeU && a.degreeV === b.degreeV && equal(a.knotsU, b.knotsU) && equal(a.knotsV, b.knotsV)
    && a.weights.length === b.weights.length && a.weights.every((row, i) => equal(row, b.weights[i]))
    && a.controlPoints.length === b.controlPoints.length && a.controlPoints.every((row, i) =>
      row.length === b.controlPoints[i].length && row.every((point, j) => equal(point, b.controlPoints[i][j])));
}
