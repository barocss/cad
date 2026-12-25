import { add, cross, dot, len, scale, sub, subScaled, div3 } from '../core/vec3.js';
import { bernsteinVectorLowerBound } from './bernstein-vector-bound.js';
import { cubicMotion, type ClosedSweepCurvatureFrame, type CurvatureFrameLaw, type SweepRailSpan } from './closed-rmf-fit.js';

export function prepareClosedSweepCurvatureFrame(spans: readonly SweepRailSpan[], law: CurvatureFrameLaw,
  refuse: (code: 'GEOMETRY', detail: string) => never): ClosedSweepCurvatureFrame {
  let minimumCurvaturePerMM = Infinity;
  const motions = spans.map(span => {
    const [v0, v1, v2] = span.poles.slice(1).map((p, i) => scale(sub(p, span.poles[i]), 3));
    const a0 = scale(sub(v1, v0), 2), a1 = scale(sub(v2, v1), 2);
    // The nominal cubic term cancels in velocity × acceleration.
    const crossPoles = [cross(v0, a0), cross(v0, v2), cross(v2, a1)];
    const speed = Math.max(len(v0), len(v1), len(v2));
    const reach = span.poles.reduce((n, pole) => Math.max(n, len(pole)), 0);
    const roundoff = 512 * Number.EPSILON * Math.max(1, speed * Math.max(len(a0), len(a1)), reach * (speed + len(a0) + len(a1)));
    const bound = bernsteinVectorLowerBound(crossPoles, roundoff, 8) / speed ** 3;
    if (!(bound > 0))
      return refuse('GEOMETRY', law === 'binormal'
        ? '[SWEEP_BINORMAL] Binormal needs nonzero curvature along the entire rail, including each join.'
        : '[SWEEP_FRENET] Frenet needs nonzero curvature along the entire rail, including each join.');
    minimumCurvaturePerMM = Math.min(minimumCurvaturePerMM, bound);
    const motion = cubicMotion(span), jerk = scale(sub(a1, a0), 1 / (span.end - span.start) ** 3);
    return { motion, jerk };
  });
  return {
    law, minimumCurvaturePerMM,
    frame: (span, u, tangent, tangentDerivative) => {
      const { motion, jerk } = motions[span], { velocity, acceleration } = motion(u);
      const normal = cross(velocity, acceleration), normalRate = cross(velocity, jerk), length = len(normal);
      const binormal = div3(normal, length);
      const rate = scale(subScaled(normalRate, binormal, dot(binormal, normalRate)), 1 / length);
      return law === 'binormal' ? { x: binormal, dx: rate }
        : { x: cross(binormal, tangent), dx: add(cross(rate, tangent), cross(binormal, tangentDerivative)) };
    },
  };
}
