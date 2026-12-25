import { dot, len, sub, unit, subScaled, dir3 } from '../core/vec3.js';
import type { Point } from '../types.js';

/** Double-reflection transport on the original rail stations. */
export function transportedSweepAxes(stations: readonly { center: Point; tangent: Point }[], initialX: Point): Point[] {
  const reflect = (v: Point, axis: Point): Point => subScaled(v, axis, 2 * dot(v, axis));
  let x = initialX;
  return stations.map(({ center, tangent }, i) => {
    if (i > 0) {
      const prior = stations[i - 1], chord = dir3(center, prior.center);
      const transported = reflect(x, chord), delta = sub(tangent, reflect(prior.tangent, chord));
      const next = len(delta) > 1e-12 ? reflect(transported, unit(delta)) : transported;
      x = unit(subScaled(next, tangent, dot(next, tangent)));
    }
    return x;
  });
}
