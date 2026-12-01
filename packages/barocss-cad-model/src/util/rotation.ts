// Pure 3x3 rotation matrix helpers (Rodrigues & XYZ Euler degrees).
export type Mat3 = [number, number, number, number, number, number, number, number, number];
export type Vec3Tuple = readonly [number, number, number];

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

/** An instance's rotation (degrees about X, then Y, then Z): R = Rz · Ry · Rx. */
export function rotationMatrix(rotation: readonly number[]): Mat3 {
  return matMul(axisAngle([0, 0, 1], rotation[2] * DEG), matMul(axisAngle([0, 1, 0], rotation[1] * DEG), axisAngle([1, 0, 0], rotation[0] * DEG)));
}
