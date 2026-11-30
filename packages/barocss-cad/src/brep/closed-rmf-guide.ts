import { add, cross, dot, len, lerp, scale, sub, unit } from '../core/vec3.js';
import type { Point } from '../types.js';
import { checkClosedSweepJoins, cubicMotion, type ClosedSweepGuide, type SweepRailSpan } from './closed-rmf-fit.js';

const cubic = [1, 3, 3, 1], quadratic = [1, 2, 1], quintic = [1, 5, 10, 10, 5, 1];

function crossPoles(offset: Point[], velocity: Point[]): Point[] {
  const poles: Point[] = Array.from({ length: 6 }, () => [0, 0, 0]);
  for (const [i, d] of offset.entries()) for (const [j, v] of velocity.entries()) {
    const k = i + j;
    poles[k] = add(poles[k], scale(cross(d, v), cubic[i] * quadratic[j] / quintic[k]));
  }
  return poles;
}

/** One positive projected Bernstein hull excludes a tangent alignment over the whole interval. */
function transverseBound(poles: Point[], speed: number, threshold: number, depth: number): number {
  const axis = unit(poles.reduce((a, b) => add(a, b), [0, 0, 0]));
  const lower = poles.reduce((n, p) => Math.min(n, dot(axis, p)), Infinity);
  if (lower > threshold) return (lower - threshold) / speed;
  if (!depth) return 0;
  const left = [poles[0]], right = [poles[poles.length - 1]];
  let row = poles;
  while (row.length > 1) {
    const previous = row;
    row = previous.slice(1).map((p, i) => lerp(previous[i], p, 0.5));
    left.push(row[0]); right.push(row[row.length - 1]);
  }
  const first = transverseBound(left, speed, threshold, depth - 1);
  return first > 0 ? Math.min(first, transverseBound(right.reverse(), speed, threshold, depth - 1)) : 0;
}

export function prepareClosedSweepGuide(rail: readonly SweepRailSpan[], guide: readonly SweepRailSpan[],
  tolerance: number, refuse: (code: 'GEOMETRY', detail: string) => never): ClosedSweepGuide {
  checkClosedSweepJoins(guide, refuse, 'guide');
  let minimumTransverseMM = Infinity;
  const offsets = rail.map((span, k) => {
    const poles = guide[k].poles.map((p, i) => sub(p, span.poles[i]));
    const velocity = span.poles.slice(1).map((p, i) => scale(sub(p, span.poles[i]), 3));
    const speed = velocity.reduce((n, v) => Math.max(n, len(v)), 0);
    const reach = poles.reduce((n, p) => Math.max(n, len(p)), 0);
    const roundoff = 512 * Number.EPSILON * Math.max(1, speed * reach);
    const bound = transverseBound(crossPoles(poles, velocity), speed, tolerance * speed + roundoff, 8);
    if (!(bound > 0))
      return refuse('GEOMETRY', '[SWEEP_GUIDE] The guide does not give a nonzero transverse direction along the entire rail.');
    minimumTransverseMM = Math.min(minimumTransverseMM, bound);
    return { poles, motion: cubicMotion({ start: span.start, end: span.end, poles }) };
  });
  return {
    minimumTransverseMM,
    frame: (span, u, tangent, tangentDerivative) => {
      const { poles, motion } = offsets[span];
      const a = lerp(poles[0], poles[1], u), b = lerp(poles[1], poles[2], u), c = lerp(poles[2], poles[3], u);
      const offset = lerp(lerp(a, b, u), lerp(b, c, u), u);
      const axial = dot(offset, tangent);
      const projected = sub(offset, scale(tangent, axial));
      const x = unit(projected);
      const { velocity: d } = motion(u);
      const dp = sub(sub(d, scale(tangentDerivative, axial)), scale(tangent, dot(d, tangent) + dot(offset, tangentDerivative)));
      return { x, dx: scale(sub(dp, scale(x, dot(dp, x))), 1 / len(projected)) };
    },
  };
}
