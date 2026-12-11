// 3D vector and 3×3 matrix helpers for the studio (one copy instead of one per module). `unit` keeps a zero vector zero.
import type { Vec3 } from '../doc/refTypes';

export type { Vec3 };
/** An axis by index: 0 X, 1 Y, 2 Z (PKG-b, B2: the model's, not the viewport gizmo's). */
export type Axis3 = 0 | 1 | 2;
/** Row-major 3×3 matrix. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];
type V = readonly number[];

export const add = (a: V, b: V): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: V, b: V): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: V, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V, b: V): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a: V) => Math.hypot(a[0], a[1], a[2]);
/** |a − b|. */
export const dist = (a: V, b: V) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** a / |a| (a zero vector stays zero). */
export const unit = (a: V): Vec3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
/** Transpose of a row-major 3×3 matrix. */
export const matTranspose = (m: Mat3): Mat3 => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
/** Product A · B of two row-major 3×3 matrices. */
export const matMul = (a: Mat3, b: Mat3): Mat3 => {
  const r = new Array<number>(9).fill(0) as Mat3;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
    }
  }
  return r;
};
