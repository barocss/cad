import type { ProfileSegmentInput } from '@barocss/cad';

type XY = readonly [number, number];

/** Two-semicircle closed circular profile (`ccw`) centered at `center`. */
export function circleProfileAt(center: XY, radius: number): ProfileSegmentInput[] {
  const c: [number, number] = [center[0], center[1]];
  return [
    { kind: 'arc', start: [c[0] + radius, c[1]], center: c, direction: 'ccw' },
    { kind: 'arc', start: [c[0] - radius, c[1]], center: c, direction: 'ccw' },
  ];
}

/** Two-semicircle closed circular profile (`ccw`) centered at `[0, 0]`. */
export function circleOriginProfile(radius: number): ProfileSegmentInput[] {
  return [
    { kind: 'arc', start: [radius, 0], center: [0, 0], direction: 'ccw' },
    { kind: 'arc', start: [-radius, 0], center: [0, 0], direction: 'ccw' },
  ];
}
