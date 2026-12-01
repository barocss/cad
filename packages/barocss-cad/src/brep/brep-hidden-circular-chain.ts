import { cross, dot, len, sub } from '../core/vec3.js';
import type { Point } from '../types.js';
import type { circleOf } from './brep-tessellate.js';

type Circle = NonNullable<ReturnType<typeof circleOf>>;
const ANGULAR = 1024 * Number.EPSILON;

/** A complete one-direction sampled chain on this exact 3D rim, inside its native arc. */
export function circularChainInterval(chain: Point[], circle: Circle): [number, number] | undefined {
  const total = circle.spans.reduce((sum, span) => sum + span.phi, 0);
  if (!(total > 0 && total <= Math.PI + ANGULAR) || chain.length < 2 || chain.length > 512) return;
  const error = ANGULAR * Math.max(1, circle.r, Math.abs(circle.c[0]), Math.abs(circle.c[1]), Math.abs(circle.c[2])), normal = cross(circle.e1, circle.e2);
  const epsilon = Math.max(ANGULAR, 4 * error / circle.r);
  let previous: number | undefined, direction = 0, lo = Infinity, hi = -Infinity;
  for (const point of chain) {
    const radial = sub(point, circle.c);
    if (Math.abs(len(radial) - circle.r) > error || Math.abs(dot(radial, normal)) > error) return;
    const angle = Math.atan2(dot(radial, circle.e2), dot(radial, circle.e1));
    let t = (circle.sign * (angle - circle.a0)) % (2 * Math.PI);
    if (t < -epsilon) t += 2 * Math.PI;
    if (t > 2 * Math.PI - epsilon) t = 0;
    if (!(t >= -epsilon && t <= total + epsilon)) return;
    t = Math.max(0, Math.min(total, t));
    if (previous !== undefined && Math.abs(t - previous) > epsilon) {
      const next = Math.sign(t - previous);
      if (direction && next !== direction) return;
      direction = next;
    }
    previous = t;
    lo = Math.min(lo, t);
    hi = Math.max(hi, t);
  }
  return direction ? [lo, hi] : undefined;
}
