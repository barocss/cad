import type { Body, Quat, Vec3 } from './internal-types.js';

export function multiplyQuaternion(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  return [aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz];
}
export function advanceOrientation(orientation: Quat, angularVelocity: Vec3, dt: number): Quat {
  const wx = angularVelocity[0], wy = angularVelocity[1], wz = angularVelocity[2];
  const speed = Math.hypot(wx, wy, wz);
  if (speed === 0) return [orientation[0], orientation[1], orientation[2], orientation[3]];
  const halfAngle = speed * dt / 2;
  const s = Math.sin(halfAngle) / speed;
  const dx = wx * s, dy = wy * s, dz = wz * s, dw = Math.cos(halfAngle);
  const ox = orientation[0], oy = orientation[1], oz = orientation[2], ow = orientation[3];
  const nx = dw * ox + dx * ow + dy * oz - dz * oy;
  const ny = dw * oy - dx * oz + dy * ow + dz * ox;
  const nz = dw * oz + dx * oy - dy * ox + dz * ow;
  const nw = dw * ow - dx * ox - dy * oy - dz * oz;
  const norm = Math.hypot(nx, ny, nz, nw);
  return [nx / norm, ny / norm, nz / norm, nw / norm];
}

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, value: number): Vec3 => [a[0] * value, a[1] * value, a[2] * value];
export const dot = (a: Vec3, b: Vec3): number => 0 + a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const inverse = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
export function rotate(q: Quat, v: Vec3): Vec3 {
  const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
  const vx = v[0], vy = v[1], vz = v[2];
  const tx = (qy * vz - qz * vy) * 2;
  const ty = (qz * vx - qx * vz) * 2;
  const tz = (qx * vy - qy * vx) * 2;
  return [
    vx + (tx * qw + (qy * tz - qz * ty)),
    vy + (ty * qw + (qz * tx - qx * tz)),
    vz + (tz * qw + (qx * ty - qy * tx)),
  ];
}
export function localPoint(body: Body, point: Vec3): Vec3 {
  const q = body.orientation, p = body.positionM;
  const qx = -q[0], qy = -q[1], qz = -q[2], qw = q[3];
  const vx = point[0] - p[0], vy = point[1] - p[1], vz = point[2] - p[2];
  const tx = (qy * vz - qz * vy) * 2;
  const ty = (qz * vx - qx * vz) * 2;
  const tz = (qx * vy - qy * vx) * 2;
  return [
    vx + (tx * qw + (qy * tz - qz * ty)),
    vy + (ty * qw + (qz * tx - qx * tz)),
    vz + (tz * qw + (qx * ty - qy * tx)),
  ];
}
export function worldPoint(body: Body, point: Vec3): Vec3 {
  const q = body.orientation, p = body.positionM;
  const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
  const vx = point[0], vy = point[1], vz = point[2];
  const tx = (qy * vz - qz * vy) * 2;
  const ty = (qz * vx - qx * vz) * 2;
  const tz = (qx * vy - qy * vx) * 2;
  return [
    p[0] + (vx + (tx * qw + (qy * tz - qz * ty))),
    p[1] + (vy + (ty * qw + (qz * tx - qx * tz))),
    p[2] + (vz + (tz * qw + (qx * ty - qy * tx))),
  ];
}
export function inverseInertia(body: Body, vector: Vec3): Vec3 {
  const q = body.orientation, inv = body.inverseInertiaLocal;
  const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
  const iqx = -qx, iqy = -qy, iqz = -qz;
  const vx = vector[0], vy = vector[1], vz = vector[2];
  const t1x = (iqy * vz - iqz * vy) * 2;
  const t1y = (iqz * vx - iqx * vz) * 2;
  const t1z = (iqx * vy - iqy * vx) * 2;
  const lx = (vx + (t1x * qw + (iqy * t1z - iqz * t1y))) * inv[0];
  const ly = (vy + (t1y * qw + (iqz * t1x - iqx * t1z))) * inv[1];
  const lz = (vz + (t1z * qw + (iqx * t1y - iqy * t1x))) * inv[2];
  const t2x = (qy * lz - qz * ly) * 2;
  const t2y = (qz * lx - qx * lz) * 2;
  const t2z = (qx * ly - qy * lx) * 2;
  return [
    lx + (t2x * qw + (qy * t2z - qz * t2y)),
    ly + (t2y * qw + (qz * t2x - qx * t2z)),
    lz + (t2z * qw + (qx * t2y - qy * t2x)),
  ];
}
export function inertia(body: Body, vector: Vec3): Vec3 {
  const q = body.orientation, inv = body.inverseInertiaLocal;
  const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
  const iqx = -qx, iqy = -qy, iqz = -qz;
  const vx = vector[0], vy = vector[1], vz = vector[2];
  const t1x = (iqy * vz - iqz * vy) * 2;
  const t1y = (iqz * vx - iqx * vz) * 2;
  const t1z = (iqx * vy - iqy * vx) * 2;
  const lx = (vx + (t1x * qw + (iqy * t1z - iqz * t1y))) / inv[0];
  const ly = (vy + (t1y * qw + (iqz * t1x - iqx * t1z))) / inv[1];
  const lz = (vz + (t1z * qw + (iqx * t1y - iqy * t1x))) / inv[2];
  const t2x = (qy * lz - qz * ly) * 2;
  const t2y = (qz * lx - qx * lz) * 2;
  const t2z = (qx * ly - qy * lx) * 2;
  return [
    lx + (t2x * qw + (qy * t2z - qz * t2y)),
    ly + (t2y * qw + (qz * t2x - qx * t2z)),
    lz + (t2z * qw + (qx * t2y - qy * t2x)),
  ];
}
