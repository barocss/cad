import { binary64Dyadic } from '../core/dyadic.js';
import type { Point } from '../types.js';

// In this basis a polynomial is sum(c[i] * t^i * (1-t)^(degree-i)).
// Its coefficients include the positive binomial weights, so products are convolutions.
function product(a: readonly bigint[], b: readonly bigint[]): bigint[] {
  const values = Array<bigint>(a.length + b.length - 1).fill(0n);
  for (const [i, x] of a.entries()) for (const [j, y] of b.entries()) values[i + j] += x * y;
  return values;
}

const squareLength = (axes: bigint[][]): bigint[] => axes.map(axis => product(axis, axis))
  .reduce((a, b) => a.map((value, i) => value + b[i]));

/** Sufficient curvature bound on one original polynomial cubic. Uses the actual binary64 inputs. */
export function cubicClearsRadius(poles: readonly Point[], paddedRadius: number): boolean {
  const values = poles.flat().concat(paddedRadius).map(binary64Dyadic);
  const power = values.reduce((largest, value) => Math.max(largest, value.k), 0);
  const scaled = values.map(value => value.m << BigInt(power - value.k));
  const velocity = [0, 1, 2].map(axis => Array.from({ length: 3 }, (_, i) =>
    3n * (scaled[(i + 1) * 3 + axis] - scaled[i * 3 + axis])));
  const acceleration = velocity.map(([a, b, c]) => [2n * (b - a), 2n * (c - b)]);
  velocity.forEach(axis => { axis[1] *= 2n; });
  const cross = velocity.map((_, i) => {
    const j = (i + 1) % 3, k = (i + 2) % 3;
    const left = product(velocity[j], acceleration[k]), right = product(velocity[k], acceleration[j]);
    return left.map((value, coefficient) => value - right[coefficient]);
  });
  const speed2 = squareLength(velocity);
  const speed6 = product(product(speed2, speed2), speed2);
  const radius2 = scaled[scaled.length - 1] ** 2n;
  // Elevate |velocity x acceleration|^2 from degree 6 to 12 by multiplying by 1.
  const bend2 = product(squareLength(cross), [1n, 6n, 15n, 20n, 15n, 6n, 1n]);
  // Both expressions have denominator^6. Strictly positive coefficients prove
  // speed^6 > radius^2 * |velocity x acceleration|^2 on the full closed interval.
  return speed6.every((value, i) => value > radius2 * bend2[i]);
}
