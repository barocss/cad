import type { Vec3 } from '@barocss/cad';

type Vec3Like = readonly number[];

export const sub3 = (a: Vec3Like, b: Vec3Like): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

export const dot3 = (a: Vec3Like, b: Vec3Like): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export const cross3 = (a: Vec3Like, b: Vec3Like): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

export const dist3 = (a: Vec3Like, b: Vec3Like): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export const norm3 = (v: Vec3Like, fallback: Vec3 = [0, 0, 1], eps = 1e-12): Vec3 => {
  const m = Math.hypot(v[0], v[1], v[2]);
  return m > eps ? [v[0] / m, v[1] / m, v[2] / m] : fallback;
};
