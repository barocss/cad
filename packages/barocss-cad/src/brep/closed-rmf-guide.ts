import { cross, dot, len, lerp, scale, sub, unit, addScaled, subScaled } from '../core/vec3.js';
import type { Point } from '../types.js';
import { bernsteinVectorLowerBound } from './bernstein-vector-bound.js';
import { checkClosedSweepJoins, cubicMotion, type ClosedSweepGuide, type SweepRailSpan } from './closed-rmf-fit.js';

const cubic = [1, 3, 3, 1], quadratic = [1, 2, 1], quintic = [1, 5, 10, 10, 5, 1];

function crossPoles(offset: Point[], velocity: Point[]): Point[] {
  const poles: Point[] = Array.from({ length: 6 }, () => [0, 0, 0]);
  for (const [i, d] of offset.entries()) for (const [j, v] of velocity.entries()) {
    const k = i + j;
    poles[k] = addScaled(poles[k], cross(d, v), cubic[i] * quadratic[j] / quintic[k]);
  }
  return poles;
}

export function projectSweepDirection(offset: Point, d: Point, tangent: Point, tangentDerivative: Point) {
  const axial = dot(offset, tangent), projected = subScaled(offset, tangent, axial);
  const x = unit(projected);
  const dp = subScaled(sub(d, scale(tangentDerivative, axial)), tangent, dot(d, tangent) + dot(offset, tangentDerivative));
  return { x, dx: scale(subScaled(dp, x, dot(dp, x)), 1 / len(projected)) };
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
    const bound = bernsteinVectorLowerBound(crossPoles(poles, velocity), tolerance * speed + roundoff, 8) / speed;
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
      return projectSweepDirection(offset, motion(u).velocity, tangent, tangentDerivative);
    },
  };
}
