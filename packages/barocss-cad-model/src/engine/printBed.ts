import type { StudioDoc } from '../doc/types';
import type { Vec3 } from './vec3';

function cleanAxis(v: number): number {
  if (Math.abs(v) < 1e-12) return 0;
  if (Math.abs(v - 1) < 1e-12) return 1;
  if (Math.abs(v + 1) < 1e-12) return -1;
  return v;
}

/** Normalize a 3D direction vector and snap axis-aligned components within 1e-12. */
export function normalizePrintVector(v: readonly number[]): Vec3 | null {
  if (v.length !== 3 || !v.every(Number.isFinite)) return null;
  const l = Math.hypot(v[0], v[1], v[2]);
  if (!(l > 1e-12)) return null;
  return [cleanAxis(v[0] / l), cleanAxis(v[1] / l), cleanAxis(v[2] / l)];
}

/**
 * Given a planar face's outward unit normal `n`, return the upward build direction (`+Z_bed`)
 * that places that face flat downwards (`-Z_bed`) on the `Z=0` print bed.
 */
export function printFaceDirection(normal: readonly number[]): Vec3 {
  const n = normalizePrintVector(normal);
  if (!n) throw new RangeError('Print face normal must be a finite non-zero 3D vector.');
  return [cleanAxis(-n[0]), cleanAxis(-n[1]), cleanAxis(-n[2])];
}

/** The rotation (row-major) turning the unit direction `d` onto +Z: the shortest turn (half a turn about X for -Z). */
export function rotationToUp(d: readonly number[]): number[] {
  const l = Math.hypot(d[0], d[1], d[2]), x = d[0] / l, y = d[1] / l, z = d[2] / l;
  if (z < -1 + 1e-12) return [1, 0, 0, 0, -1, 0, 0, 0, -1];
  const vx = y, vy = -x, k = 1 / (1 + z);
  return [1 - k * vy * vy, k * vx * vy, vy, k * vx * vy, 1 - k * vx * vx, -vx, -vy, vx, 1 - k * (vx * vx + vy * vy)];
}

/** A rotation (row-major, p' = R*p) and a translation as 3MF's 12 numbers (row vectors: the rows are R's columns). */
export const toThreeMfTransform = (R: readonly number[], t: readonly number[]): number[] => [
  R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8], t[0], t[1], t[2],
];

/** Row-major 12-number affine `[r00,r01,r02, r10,r11,r12, r20,r21,r22, tx,ty,tz]` for `R*p + t`. */
export const toAffine12Transform = (R: readonly number[], t: readonly number[]): number[] => [
  R[0], R[1], R[2], R[3], R[4], R[5], R[6], R[7], R[8], t[0], t[1], t[2],
];

/** Column-major 4x4 matrix placing model coordinates onto the `Z=0` print bed. */
export const toColumnMajorMat4 = (R: readonly number[], t: readonly number[]): number[] => [
  R[0], R[3], R[6], 0,
  R[1], R[4], R[7], 0,
  R[2], R[5], R[8], 0,
  t[0], t[1], t[2], 1,
];

/** Compute rotation, Z=0 bed translation (optionally centered on `bedVolume`), and bounds across position buffers. */
export function printBedTransformOf(
  positionsList: readonly ArrayLike<number>[],
  direction: readonly number[],
  options: { readonly bedVolume?: readonly [number, number, number] } = {},
): {
  readonly direction: Vec3;
  readonly rotation: number[];
  readonly translation: Vec3;
  readonly threeMfTransform: number[];
  readonly affine12: number[];
  readonly matrix4: number[];
  readonly bounds: { readonly min: Vec3; readonly max: Vec3 };
} {
  const dir = normalizePrintVector(direction);
  if (!dir) throw new RangeError('Print direction must be a finite non-zero 3D vector.');
  const R = rotationToUp(dir);
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const P of positionsList) {
    for (let i = 0; i < P.length; i += 3) {
      for (let a = 0; a < 3; a++) {
        const v = R[3 * a] * P[i] + R[3 * a + 1] * P[i + 1] + R[3 * a + 2] * P[i + 2];
        if (v < lo[a]) lo[a] = v;
        if (v > hi[a]) hi[a] = v;
      }
    }
  }
  const hasPoints = Number.isFinite(lo[0]);
  const bed = options.bedVolume;
  const t: Vec3 = !hasPoints
    ? [0, 0, 0]
    : bed
      ? [bed[0] / 2 - (lo[0] + hi[0]) / 2, bed[1] / 2 - (lo[1] + hi[1]) / 2, -lo[2]]
      : [0, 0, -lo[2]];
  return {
    direction: dir,
    rotation: R,
    translation: t,
    threeMfTransform: toThreeMfTransform(R, t),
    affine12: toAffine12Transform(R, t),
    matrix4: toColumnMajorMat4(R, t),
    bounds: hasPoints
      ? {
          min: [lo[0] + t[0], lo[1] + t[1], lo[2] + t[2]],
          max: [hi[0] + t[0], hi[1] + t[1], hi[2] + t[2]],
        }
      : { min: [0, 0, 0], max: [0, 0, 0] },
  };
}

export type { StudioDoc };
