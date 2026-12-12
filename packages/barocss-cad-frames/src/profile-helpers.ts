import type { ProfileSegmentInput } from '@barocss/cad';

type XY = readonly [number, number];

/** Two-semicircle closed circular profile in 2D (`ccw`) for holes and bosses. */
export function circleHoleProfile(center: XY, radius: number): ProfileSegmentInput[] {
  const c: [number, number] = [center[0], center[1]];
  return [
    { kind: 'arc', start: [c[0] + radius, c[1]], center: c, direction: 'ccw' },
    { kind: 'arc', start: [c[0] - radius, c[1]], center: c, direction: 'ccw' },
  ];
}
