import { add, dot, lerp, unit } from '../core/vec3.js';
import type { Point } from '../types.js';

/** One positive projected Bernstein hull certifies a nonzero vector over the whole interval. */
export function bernsteinVectorLowerBound(poles: Point[], threshold: number, depth: number): number {
  const axis = unit(poles.reduce((a, b) => add(a, b), [0, 0, 0]));
  const lower = poles.reduce((n, p) => Math.min(n, dot(axis, p)), Infinity);
  if (lower > threshold) return lower - threshold;
  if (!depth) return 0;
  const left = [poles[0]], right = [poles[poles.length - 1]];
  let row = poles;
  while (row.length > 1) {
    const previous = row;
    row = previous.slice(1).map((p, i) => lerp(previous[i], p, 0.5));
    left.push(row[0]); right.push(row[row.length - 1]);
  }
  const first = bernsteinVectorLowerBound(left, threshold, depth - 1);
  return first > 0 ? Math.min(first, bernsteinVectorLowerBound(right.reverse(), threshold, depth - 1)) : 0;
}
