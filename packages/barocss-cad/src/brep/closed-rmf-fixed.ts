import { cross, len, scale, sub, unit } from '../core/vec3.js';
import type { Point } from '../types.js';
import { bernsteinVectorLowerBound } from './bernstein-vector-bound.js';
import type { ClosedSweepFixed, SweepRailSpan } from './closed-rmf-fit.js';
import { projectSweepDirection } from './closed-rmf-guide.js';

const zero: Point = [0, 0, 0];

export function prepareClosedSweepFixed(spans: readonly SweepRailSpan[], direction: Point,
  refuse: (code: 'GEOMETRY', detail: string) => never): ClosedSweepFixed {
  const hasDirection = direction.every(Number.isFinite);
  const magnitude = hasDirection ? Math.max(Math.abs(direction[0]), Math.abs(direction[1]), Math.abs(direction[2])) : 0;
  if (!(magnitude > 0))
    return refuse('GEOMETRY', '[SWEEP_FIXED_FRAME] The fixed direction needs three finite components and nonzero length.');
  const axis = unit([direction[0] / magnitude, direction[1] / magnitude, direction[2] / magnitude]);
  let minimumFixedTransverse = Infinity;
  for (const span of spans) {
    const velocity = span.poles.slice(1).map((point, i) => scale(sub(point, span.poles[i]), 3));
    const speed = velocity.reduce((n, v) => Math.max(n, len(v)), 0);
    const reach = span.poles.reduce((n, point) => Math.max(n, len(point)), 0);
    const roundoff = 512 * Number.EPSILON * Math.max(speed, reach);
    const bound = bernsteinVectorLowerBound(velocity.map(v => cross(axis, v)), roundoff, 8) / speed;
    if (!(bound > 0))
      return refuse('GEOMETRY', '[SWEEP_FIXED_FRAME] Fixed direction must stay transverse to the rail tangent along the entire rail.');
    minimumFixedTransverse = Math.min(minimumFixedTransverse, bound);
  }
  return {
    minimumFixedTransverse,
    frame: (_span, _u, tangent, tangentDerivative) => projectSweepDirection(axis, zero, tangent, tangentDerivative),
  };
}
