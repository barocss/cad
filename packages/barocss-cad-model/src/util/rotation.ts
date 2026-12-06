// Pure 3x3 rotation matrix helpers (Rodrigues & XYZ Euler degrees).
import type { Vec3 } from '../doc/refTypes';

export type Mat3 = [number, number, number, number, number, number, number, number, number];
export type Vec3Tuple = Readonly<Vec3>;

export const matMul = (a: Mat3, b: Mat3): Mat3 => {
  const r = new Array(9).fill(0) as Mat3;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
  return r;
};

/** Rotation by `angle` radians about the unit `axis` (Rodrigues). */
export function axisAngle(axis: Vec3Tuple, angle: number): Mat3 {
  const [x, y, z] = axis, c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
  return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c];
}

export const DEG = Math.PI / 180;

export const IDENTITY_MAT3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** Apply a row-major 3x3 rotation matrix to a 3D vector. */
export function applyMat3(m: Mat3, v: readonly number[]): [number, number, number] {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function cleanDeg(deg: number): number {
  const nearest = Math.round(deg);
  const v = Math.abs(deg - nearest) < 1e-12 ? nearest : deg;
  return Math.abs(v) < 1e-12 ? 0 : v;
}

/**
 * Decompose an arbitrary proper 3x3 rotation matrix into minimal sequential kernel rotate steps
 * (`x` -> `y` -> `z` Euler order, where `R = Rz · Ry · Rx`), preferring 0 or 1 step for identity
 * and pure single-axis rotations.
 */
export function rotationMatrixToSteps(m: Mat3): { axis: 'x' | 'y' | 'z'; angle: number }[] {
  if (
    m[0] > 1 - 1e-12 && m[4] > 1 - 1e-12 && m[8] > 1 - 1e-12
    && Math.abs(m[1]) < 1e-14 && Math.abs(m[2]) < 1e-14
    && Math.abs(m[3]) < 1e-14 && Math.abs(m[5]) < 1e-14
    && Math.abs(m[6]) < 1e-14 && Math.abs(m[7]) < 1e-14
  ) return [];
  if (Math.abs(m[0] - 1) < 1e-12 && Math.abs(m[1]) < 1e-14 && Math.abs(m[2]) < 1e-14) {
    const a = cleanDeg(Math.atan2(m[7], m[4]) / DEG);
    return a ? [{ axis: 'x', angle: a }] : [];
  }
  if (Math.abs(m[4] - 1) < 1e-12 && Math.abs(m[3]) < 1e-14 && Math.abs(m[5]) < 1e-14) {
    const a = cleanDeg(Math.atan2(m[2], m[0]) / DEG);
    return a ? [{ axis: 'y', angle: a }] : [];
  }
  if (Math.abs(m[8] - 1) < 1e-12 && Math.abs(m[6]) < 1e-14 && Math.abs(m[7]) < 1e-14) {
    const a = cleanDeg(Math.atan2(m[3], m[0]) / DEG);
    return a ? [{ axis: 'z', angle: a }] : [];
  }
  const sy = Math.max(-1, Math.min(1, -m[6]));
  const cy = Math.hypot(m[7], m[8]);
  let rx: number, ry: number, rz: number;
  if (cy < 1e-12) {
    rx = 0;
    ry = sy > 0 ? 90 : -90;
    rz = cleanDeg(Math.atan2(-m[1], m[4]) / DEG);
  } else {
    rx = cleanDeg(Math.atan2(m[7], m[8]) / DEG);
    ry = cleanDeg(Math.atan2(sy, cy) / DEG);
    rz = cleanDeg(Math.atan2(m[3], m[0]) / DEG);
  }
  const steps: { axis: 'x' | 'y' | 'z'; angle: number }[] = [];
  if (rx) steps.push({ axis: 'x', angle: rx });
  if (ry) steps.push({ axis: 'y', angle: ry });
  if (rz) steps.push({ axis: 'z', angle: rz });
  return steps;
}

/** An instance's rotation (degrees about X, then Y, then Z): R = Rz · Ry · Rx. */
export function rotationMatrix(rotation: readonly number[]): Mat3 {
  return matMul(axisAngle([0, 0, 1], rotation[2] * DEG), matMul(axisAngle([0, 1, 0], rotation[1] * DEG), axisAngle([1, 0, 0], rotation[0] * DEG)));
}
